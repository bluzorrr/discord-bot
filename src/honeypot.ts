/**
 * Honeypot channels: nobody is meant to type there, so whoever does is treated as a spam bot or a hacked account.
 * Nobody is immune, moderators included. /honeypot sets it up; the Gateway watches the channels and calls spring().
 */
import { type Env, type Interaction, type Result, type User, api, avatarUrl, defer, reply, has, ok, no, send, embeds, note, optionMap, textBlock, V2, PERM } from "./discord.ts";
import { channelPermissions } from "./access.ts";
import { gateway } from "./leveling.ts";

export interface Trap {
  channel_id: string; guild_id: string; log_channel_id: string | null; action: "softban" | "ban";
  options: string; message_id: string | null; warmer_id: string | null; caught: number; daily_at: number;
}
export interface Hit { guild_id: string; channel_id: string; message_id: string; user: User; roles: string[] }

const DAY = 86_400_000;
const EMBED_LINKS = 1n << 14n, VIEW = 1n << 10n;
const POT = { name: "🍯" };
const flags = (t: Trap) => new Set<string>(JSON.parse(t.options));

const find = (env: Env, channel: string) => env.DB.prepare("SELECT * FROM honeypots WHERE channel_id = ?").bind(channel).first<Trap>();
const inGuild = async (env: Env, guild: string) =>
  (await env.DB.prepare("SELECT * FROM honeypots WHERE guild_id = ?").bind(guild).all<Trap>()).results;
const quietly = (work: Promise<unknown>) => work.catch((err) => console.error(err));

// --- the warning in the channel

async function warning(env: Env, trap: Trap) {
  const me = await api<User>(env, "GET", "/users/@me");
  const ban = trap.action === "ban";
  return {
    flags: V2,
    allowed_mentions: { parse: [] },
    components: [{ type: 17, accent_color: 0xf5a623, components: [
      { type: 9, accessory: { type: 11, media: { url: avatarUrl(me) } }, components: [textBlock(
        `## DO NOT SEND MESSAGES IN THIS CHANNEL\nThis channel is used to catch spam bots. Any messages sent here will result in **${ban ? "a ban" : "a softban"}**.`)] },
      { type: 1, components: [{ type: 2, style: 2, custom_id: "hp:count", disabled: true, emoji: POT, label: `${ban ? "Bans" : "Kicks"}: ${trap.caught}` }] },
    ] }],
  };
}

/** Posts the warning, or updates the one already there. Returns its ID. */
async function showWarning(env: Env, trap: Trap): Promise<string> {
  const path = `/channels/${trap.channel_id}/messages`;
  const body = await warning(env, trap);
  if (trap.message_id) {
    try {
      await api(env, "PATCH", `${path}/${trap.message_id}`, body);
      return trap.message_id;
    } catch (err) {
      if (!String(err).includes(": 404 ")) throw err; // deleted by hand: post a new one
    }
  }
  return (await api<{ id: string }>(env, "POST", path, body)).id;
}

async function remove(env: Env, trap: Trap): Promise<void> {
  await env.DB.prepare("DELETE FROM honeypots WHERE channel_id = ?").bind(trap.channel_id).run();
  for (const id of [trap.message_id, trap.warmer_id]) {
    if (id) await quietly(api(env, "DELETE", `/channels/${trap.channel_id}/messages/${id}`));
  }
}

// --- /honeypot

const label = (text: string, description: string, component: object) => ({ type: 18, label: text, description, component });
const choice = (value: string, text: string, description: string, on: boolean) => ({ value, label: text, description, default: on });

async function setupForm(env: Env, guild: string): Promise<Response> {
  const old = (await inGuild(env, guild))[0];
  const on = old ? flags(old) : new Set(["reinvite", "warning", "dm"]);
  const channel = (custom_id: string, id: string | null | undefined, required: boolean) => ({
    type: 8, custom_id, channel_types: [0, 5], required, min_values: required ? 1 : 0,
    ...(id && { default_values: [{ id, type: "channel" }] }),
  });
  const action = old?.action ?? "softban";
  return Response.json({ type: 9, data: { custom_id: "hp:setup", title: "Honeypot", components: [
    label("Honeypot Channel", "Anyone who sends a message here is kicked or banned", channel("channel", old?.channel_id, true)),
    label("Log Channel", "Where to log the kicks and bans", channel("log", old?.log_channel_id, false)),
    label("Action", "What should I do to the message author?", { type: 21, custom_id: "action", options: [
      choice("softban", "Softban (kick)", "Bans and unbans to delete their recent messages", action === "softban"),
      choice("ban", "Ban", "Permanently bans and deletes their recent messages", action === "ban"),
      choice("disabled", "Disabled", "Turn this honeypot off", false),
    ] }),
    label("Options", "Extra things to do", { type: 22, custom_id: "options", required: false, min_values: 0, options: [
      choice("forward", "Forward Message", "Forward the triggering message to the log channel", on.has("forward")),
      choice("reinvite", "Reinvite", "Put an invite to rejoin in the DM (softban only)", on.has("reinvite")),
      choice("timeout", "Timeout Too", "Time them out for 1 hour, to limit them if they rejoin", on.has("timeout")),
      choice("warning", "Warning Embed", "Send a warning message in the honeypot channel", on.has("warning")),
      choice("dm", "DM Member", "Tell them they triggered the honeypot", on.has("dm")),
    ] }),
    label("Experiments", "Optional extras", { type: 3, custom_id: "experiments", required: false, min_values: 0, max_values: 5, placeholder: "Select experiments to enable", options: [
      choice("recent", "Only More Recent Delete", "Delete the last 15 minutes of messages instead of 1 hour", on.has("recent")),
      choice("warmer", "Channel Warmer", "Keep the honeypot channel active (every day)", on.has("warmer")),
      choice("name", "Random Channel Name", "Rename the honeypot channel every day", on.has("name")),
      choice("chaos", "Random Channel Name (Chaos)", "Rename it to random characters every day", on.has("chaos")),
      choice("many", "Many Honeypots", "Keep your other honeypots when setting up another", on.has("many")),
    ] }),
  ] } });
}

const allowed = (env: Env, i: Interaction) => has(env, i, PERM.MANAGE_GUILD) && has(env, i, PERM.BAN);
const DENIED = "You need the Manage Server and Ban Members permissions.";

export async function honeypotCommand(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  if (!allowed(env, i)) return reply(DENIED);
  const sub = i.data!.options![0];
  if (sub.name === "setup") return setupForm(env, i.guild_id!);
  const channel = String(optionMap(sub.options).channel);
  return defer(env, ctx, i, async () => {
    const trap = await find(env, channel);
    if (!trap || trap.guild_id !== i.guild_id) return no(`<#${channel}> isn't a honeypot.`);
    await remove(env, trap);
    await gateway(env).trapsChanged();
    return ok(`<#${channel}> is no longer a honeypot.`);
  });
}

/** The submitted setup form. */
export async function honeypotForm(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  if (!allowed(env, i)) return reply(DENIED);
  const sent = Object.fromEntries((i.data!.components ?? []).map((c: any) => [c.component.custom_id, c.component.values ?? c.component.value]));
  const guild = i.guild_id!;
  return defer(env, ctx, i, () => setup(env, guild, sent));
}

export async function setup(env: Env, guild: string, sent: Record<string, any>): Promise<Result> {
  const channel: string = sent.channel?.[0];
  const log: string | null = sent.log?.[0] ?? null;
  const action: string = sent.action;
  const options: string[] = [...(sent.options ?? []), ...(sent.experiments ?? [])];
  const all = await inGuild(env, guild);
  const old = all.find((t) => t.channel_id === channel);
  if (action === "disabled") {
    if (old) await remove(env, old);
    await gateway(env).trapsChanged();
    return ok(`The honeypot in <#${channel}> is off.`);
  }
  if (action !== "softban" && action !== "ban") return no("Choose what I should do.");
  if (log === channel) return no("The log channel can't be the honeypot itself.");

  const me = await api<{ user: { id: string }; roles: string[] }>(env, "GET", `/guilds/${guild}/members/${env.DISCORD_APPLICATION_ID}`);
  const can = await channelPermissions(env, guild, channel, env.DISCORD_APPLICATION_ID, me.roles);
  if (can === null) return no("I can't find that channel in this server.");
  const needed: [boolean, bigint, string][] = [
    [true, VIEW, "View Channel"], [true, PERM.BAN, "Ban Members"], [true, PERM.SEND, "Send Messages"],
    [options.includes("warning"), EMBED_LINKS, "Embed Links"],
    [options.includes("timeout"), PERM.MODERATE, "Timeout Members"],
    [options.includes("name") || options.includes("chaos"), PERM.MANAGE_CHANNELS, "Manage Channels"],
  ];
  const missing = needed.filter(([wanted, bit]) => wanted && !(can & (bit | (1n << 3n)))).map(([, , name]) => name);
  if (missing.length) return no(`I need ${missing.join(", ")} in <#${channel}> first.`);

  const trap: Trap = {
    channel_id: channel, guild_id: guild, log_channel_id: log, action, options: JSON.stringify(options),
    message_id: old?.message_id ?? null, warmer_id: old?.warmer_id ?? null, caught: old?.caught ?? 0, daily_at: Date.now() + DAY,
  };
  if (options.includes("warning")) {
    trap.message_id = await showWarning(env, trap);
  } else if (trap.message_id) {
    await quietly(api(env, "DELETE", `/channels/${channel}/messages/${trap.message_id}`));
    trap.message_id = null;
  }
  if (!options.includes("many")) for (const other of all.filter((t) => t.channel_id !== channel)) await remove(env, other);
  await env.DB.prepare("INSERT OR REPLACE INTO honeypots (channel_id, guild_id, log_channel_id, action, options, message_id, warmer_id, caught, daily_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(channel, guild, log, action, trap.options, trap.message_id, trap.warmer_id, trap.caught, trap.daily_at).run();
  await gateway(env).trapsChanged();
  return ok(`Honeypot set in <#${channel}>. Anyone who types there gets ${action === "ban" ? "banned" : "softbanned"}, moderators too.` +
    `\nKeep my role above everyone's: I can't touch the server owner or roles higher than mine.`);
}

// --- someone typed in it

/** Somewhere to invite a softbanned member back to, which isn't the trap itself. */
async function inviteFor(env: Env, guild: { system_channel_id?: string | null }, trap: Trap): Promise<string | null> {
  try {
    let channel = guild.system_channel_id;
    if (!channel || channel === trap.channel_id) {
      const list = await api<{ id: string; type: number; position: number; permission_overwrites?: { id: string; deny: string }[] }[]>(env, "GET", `/guilds/${trap.guild_id}/channels`);
      channel = list
        .filter((c) => c.type === 0 && c.id !== trap.channel_id && c.id !== trap.log_channel_id)
        .filter((c) => !(BigInt(c.permission_overwrites?.find((o) => o.id === trap.guild_id)?.deny ?? "0") & VIEW))
        .sort((a, b) => a.position - b.position)[0]?.id;
    }
    if (!channel) return null;
    const { code } = await api<{ code: string }>(env, "POST", `/channels/${channel}/invites`, { max_age: 604800, max_uses: 1, unique: true });
    return `https://discord.gg/${code}`;
  } catch (err) {
    console.error(err);
    return null;
  }
}

export async function spring(env: Env, hit: Hit, serverLog?: string): Promise<void> {
  const trap = await find(env, hit.channel_id);
  if (!trap || trap.guild_id !== hit.guild_id) return;
  const on = flags(trap);
  const { guild_id: guild, user } = hit;
  // The honeypot's own log channel and the one from the Logging page, once each.
  const logs = [...new Set([trap.log_channel_id, serverLog].filter((c): c is string => !!c && c !== trap.channel_id))];
  const tell = async (result: Result) => {
    for (const log of logs) await quietly(api(env, "POST", `/channels/${log}/messages`, { embeds: embeds(result), allowed_mentions: { parse: [] } }));
  };
  const who = `<@${user.id}> (${user.username.replaceAll("_", "\\_")})`;
  const server = await api<{ name: string; owner_id: string; system_channel_id?: string | null }>(env, "GET", `/guilds/${guild}`);
  const forward = async () => {
    if (!on.has("forward")) return;
    for (const log of logs) await quietly(api(env, "POST", `/channels/${log}/messages`, { message_reference: { type: 1, message_id: hit.message_id, channel_id: hit.channel_id } }));
  };
  const erase = () => quietly(api(env, "DELETE", `/channels/${hit.channel_id}/messages/${hit.message_id}`));

  await forward(); // before the ban deletes it
  if (user.id === server.owner_id) {
    await erase();
    return tell(no(`${who} typed in the honeypot, but Discord doesn't let me punish the server owner.`));
  }

  const ban = trap.action === "ban";
  const what = ban ? "banned" : "softbanned";
  let channel: string | null = null;
  if (on.has("dm")) {
    try {
      // Sent first: once they're out of the server it can't be delivered.
      channel = (await api<{ id: string }>(env, "POST", "/users/@me/channels", { recipient_id: user.id })).id;
      const invite = !ban && on.has("reinvite") ? await inviteFor(env, server, trap) : null;
      await send(env, "POST", `/channels/${channel}/messages`, note(
        `You were ${what} from **${server.name}** for sending a message in its honeypot channel, which catches spam bots.` +
        `\nIf you didn't send it, your account may be hacked, so change your password.${invite ? `\nYou can rejoin here: ${invite}` : ""}`));
    } catch (err) {
      console.error(err);
      channel = null; // their DMs are closed
    }
  }
  if (on.has("timeout")) {
    await quietly(api(env, "PATCH", `/guilds/${guild}/members/${user.id}`, { communication_disabled_until: new Date(Date.now() + 3600_000).toISOString() }));
  }

  const reason = "Sent a message in the honeypot channel";
  try {
    await api(env, "PUT", `/guilds/${guild}/bans/${user.id}`, { delete_message_seconds: on.has("recent") ? 900 : 3600 }, reason);
  } catch (err) {
    console.error(err);
    await erase();
    if (channel) await quietly(send(env, "POST", `/channels/${channel}/messages`, note("Correction: that action didn't go through.")));
    return tell(no(`I couldn't punish ${who}. Move my role above theirs and give me Ban Members.`));
  }
  let stuck = false;
  if (!ban) {
    await api(env, "DELETE", `/guilds/${guild}/bans/${user.id}`, undefined, reason).catch((err) => (console.error(err), (stuck = true)));
  }

  const id = [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, "0")).join("");
  await env.DB.prepare("INSERT INTO cases (id, guild_id, user_id, mod_id, action, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, guild, user.id, env.DISCORD_APPLICATION_ID, ban || stuck ? "ban" : "softban", `${reason} <#${trap.channel_id}>`, Math.floor(Date.now() / 1000)).run();
  await tell(ok(`${who} was ${stuck ? "banned, but I couldn't unban them" : what} for typing in <#${trap.channel_id}> (Case: ${id}).`));

  await env.DB.prepare("UPDATE honeypots SET caught = caught + 1 WHERE channel_id = ?").bind(trap.channel_id).run();
  if (trap.message_id && on.has("warning")) await quietly(showWarning(env, { ...trap, caught: trap.caught + 1 }));
}

// --- once a day

const NAMES = ["general-2", "chat", "lounge", "media", "links", "off-topic", "memes", "chill", "hangout", "clips"];
const pick = (from: ArrayLike<string>) => from[crypto.getRandomValues(new Uint32Array(1))[0] % from.length];

/** The channel warmer and the daily renames. */
export async function daily(env: Env, trap: Trap): Promise<void> {
  // Claimed first, so something that keeps failing is tried once a day and not every tick.
  await env.DB.prepare("UPDATE honeypots SET daily_at = ? WHERE channel_id = ?").bind(Date.now() + DAY, trap.channel_id).run();
  const on = flags(trap);
  const path = `/channels/${trap.channel_id}`;
  if (on.has("chaos") || on.has("name")) {
    const name = on.has("chaos") ? Array.from({ length: 10 }, () => pick("abcdefghijklmnopqrstuvwxyz0123456789")).join("") : pick(NAMES);
    await quietly(api(env, "PATCH", path, { name }));
  }
  if (on.has("warmer")) {
    if (trap.warmer_id) await quietly(api(env, "DELETE", `${path}/messages/${trap.warmer_id}`));
    const made = await api<{ id: string }>(env, "POST", `${path}/messages`, { content: "🍯 Reminder: don't send messages in this channel.", allowed_mentions: { parse: [] } });
    await env.DB.prepare("UPDATE honeypots SET warmer_id = ? WHERE channel_id = ?").bind(made.id, trap.channel_id).run();
  }
}
