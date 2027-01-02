import { automod } from "./automod.ts";
import { appealConfig, appealLink } from "./appeals.ts";
import { roleCommand, ROLE_COMMANDS } from "./roles.ts";
import { release } from "./jail.ts";
import { type Env, type Interaction, api, defer, reply, has, isOwner, ok, no, note, embeds, send, type Result, type User, avatarUrl, pager, optionMap, PERM, sometimes } from "./discord.ts";

interface Role { id: string; position: number }

const PERMISSIONS: Record<string, bigint> = {
  ban: PERM.BAN, softban: PERM.BAN, unban: PERM.BAN, kick: PERM.KICK,
  timeout: PERM.MODERATE, untimeout: PERM.MODERATE, warn: PERM.MODERATE, warnings: PERM.MODERATE, clearwarnings: PERM.MODERATE,
  purge: PERM.MANAGE_MESSAGES, slowmode: PERM.MANAGE_CHANNELS, lock: PERM.MANAGE_CHANNELS, unlock: PERM.MANAGE_CHANNELS,
  modlog: PERM.MANAGE_GUILD, modstats: PERM.MODERATE, warnexpiry: PERM.MANAGE_GUILD, automod: PERM.MANAGE_GUILD,
  ...Object.fromEntries(ROLE_COMMANDS.map((c) => [c, PERM.MANAGE_ROLES])),
  setnick: PERM.MANAGE_NICKNAMES | PERM.MODERATE,
  view: PERM.BAN | PERM.KICK | PERM.MODERATE,
  jail: PERM.MODERATE, unjail: PERM.MODERATE,
  history: PERM.MODERATE | PERM.BAN | PERM.KICK,
  "revert-case": 0n, // checked against the case's own action
};
// softban, jail and unjail are kinds of case, not commands answered here.
export const isModCommand = (name: string) => name in PERMISSIONS && !["softban", "jail", "unjail"].includes(name);

/** Returns why the caller may not act on the target, or null if they may. */
export async function blocked(env: Env, i: Interaction, target: string, botMustOutrank = false): Promise<string | null> {
  if (target === i.member!.user.id) return "You can't do that to yourself.";
  if (target === env.DISCORD_APPLICATION_ID) return "I can't do that to myself.";
  const guild = await api<{ owner_id: string; roles: Role[] }>(env, "GET", `/guilds/${i.guild_id}`);
  if (target === guild.owner_id) return "You can't do that to the server owner.";
  const unlimited = isOwner(env, i) || i.member!.user.id === guild.owner_id;
  if (unlimited && !botMustOutrank) return null;
  let roles: string[];
  try {
    roles = (await api<{ roles: string[] }>(env, "GET", `/guilds/${i.guild_id}/members/${target}`)).roles;
  } catch (err) {
    if (String(err).includes(": 404 ")) return null; // not in the server, so no roles to outrank
    throw err;
  }
  const top = (ids: string[]) => Math.max(0, ...guild.roles.filter((r) => ids.includes(r.id)).map((r) => r.position));
  if (!unlimited && top(i.member!.roles) <= top(roles)) return "Their highest role is equal to or above yours.";
  if (botMustOutrank) {
    const me = await api<{ roles: string[] }>(env, "GET", `/guilds/${i.guild_id}/members/${env.DISCORD_APPLICATION_ID}`);
    if (top(me.roles) <= top(roles)) return "Their highest role is equal to or above mine, so move my role higher.";
  }
  return null;
}

export async function logCase(env: Env, i: Interaction, result: Result, reason?: string): Promise<void> {
  const row = await env.DB.prepare("SELECT log_channel_id FROM mod_config WHERE guild_id = ?").bind(i.guild_id).first<{ log_channel_id: string }>();
  if (!row?.log_channel_id) return;
  // A broken log channel must not make a finished action look failed.
  await api(env, "POST", `/channels/${row.log_channel_id}/messages`, {
    embeds: embeds({ kind: result.kind, tip: sometimes(env), text: `${result.text}${reason ? `\n**Reason:** ${reason}` : ""}\nBy <@${i.member!.user.id}>` }), allowed_mentions: { parse: [] },
  }).catch((err) => console.error(err));
}

interface Case { id: string; guild_id: string; user_id: string; mod_id: string; action: string; reason: string; data: string | null; created_at: number; expires_at: number | null }

const now = () => Math.floor(Date.now() / 1000);
export const newCaseId = () => [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Days a warning lasts in this server; 0 means forever. */
async function warnDays(env: Env, guild: string): Promise<number> {
  const row = await env.DB.prepare("SELECT warn_days FROM mod_config WHERE guild_id = ?").bind(guild).first<{ warn_days: number | null }>();
  return row?.warn_days ?? 30;
}

export async function addCase(env: Env, i: Interaction, id: string, user: string, action: string, reason: string, data: unknown, expires: number | null): Promise<void> {
  await env.DB.prepare("INSERT INTO cases (id, guild_id, user_id, mod_id, action, reason, data, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, i.guild_id, user, i.member!.user.id, action, reason, data === undefined ? null : JSON.stringify(data), now(), expires).run();
}

/** Lines describing what was done to this user in the last 24 hours, leaving out the case just made. */
async function recent(env: Env, guild: string, user: string, except = ""): Promise<string | undefined> {
  const { results } = await env.DB.prepare("SELECT * FROM cases WHERE guild_id = ? AND user_id = ? AND created_at > ? AND id != ? ORDER BY created_at DESC, rowid DESC LIMIT 8")
    .bind(guild, user, now() - 86400, except).all<Case>();
  if (!results.length) return undefined;
  return results.map((c) => `**Case ${c.id}**: ${c.action} by <@${c.mod_id}> <t:${c.created_at}:R> (<t:${c.created_at}:f>)`).join("\n");
}

/** Tells someone what happened to them. Returns false if their DMs are closed. */
async function dm(env: Env, guild: string, user: string, text: string): Promise<boolean> {
  try {
    const { name } = await api<{ name: string }>(env, "GET", `/guilds/${guild}`);
    const channel = await api<{ id: string }>(env, "POST", "/users/@me/channels", { recipient_id: user });
    await send(env, "POST", `/channels/${channel.id}/messages`, note(text.replace("{server}", () => `**${name}**`)));
    return true;
  } catch (err) {
    console.error(err);
    return false;
  }
}

/** The member's current timeout, if one is still running. */
async function timeoutOf(env: Env, guild: string, user: string): Promise<string | null> {
  const member = await api<{ communication_disabled_until?: string | null }>(env, "GET", `/guilds/${guild}/members/${user}`);
  const until = member.communication_disabled_until;
  return until && Date.parse(until) > Date.now() ? until : null;
}

async function revert(env: Env, i: Interaction, id: string): Promise<Result> {
  const guild = i.guild_id!;
  const found = await env.DB.prepare("SELECT * FROM cases WHERE id = ? AND guild_id = ?").bind(id, guild).first<Case>();
  if (!found) return no(`There is no case ${id.slice(0, 12)}.`);
  const user = found.user_id;
  if (!has(env, i, PERMISSIONS[found.action])) return no(`You need the permission to ${found.action} to revert this case.`);
  const why = await blocked(env, i, user);
  if (why) return no(why);

  // Undoing an older ban or timeout would also undo whatever came after it.
  const family = ["ban", "unban"].includes(found.action) ? ["ban", "unban"] : ["timeout", "untimeout"].includes(found.action) ? ["timeout", "untimeout"] : ["jail", "unjail"].includes(found.action) ? ["jail", "unjail"] : null;
  if (family) {
    const later = await env.DB.prepare("SELECT id FROM cases WHERE guild_id = ? AND user_id = ? AND action IN (?, ?) AND (created_at, rowid) > (SELECT created_at, rowid FROM cases WHERE id = ?) ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .bind(guild, user, ...family, id).first<{ id: string }>();
    if (later) return no(`Revert case ${later.id} first, because it came after this one.`);
  }

  const reason = `Reverting case ${id}`;
  const data = found.data ? JSON.parse(found.data) : null;
  let outcome = "";
  switch (found.action) {
    case "ban":
      try {
        await api(env, "DELETE", `/guilds/${guild}/bans/${user}`, undefined, reason);
      } catch (err) {
        if (!String(err).includes(": 404 ")) throw err; // already unbanned
      }
      outcome = `<@${user}> is unbanned. Deleted messages can't be restored.`;
      break;
    case "unban":
      await api(env, "PUT", `/guilds/${guild}/bans/${user}`, {}, reason);
      outcome = `<@${user}> is banned again.`;
      break;
    case "timeout":
    case "untimeout": {
      const previous = data?.previous && Date.parse(data.previous) > Date.now() ? data.previous : null;
      await api(env, "PATCH", `/guilds/${guild}/members/${user}`, { communication_disabled_until: previous }, reason);
      outcome = previous ? `<@${user}>'s earlier timeout is back.` : `<@${user}> has no timeout now.`;
      break;
    }
    case "kick":
      outcome = `A kick can't be undone, so send <@${user}> a new invite.`;
      break;
    case "softban":
      outcome = `A softban can't be undone, so send <@${user}> a new invite.`;
      break;
    case "jail": {
      const { result } = await release(env, i, user);
      if (result.kind !== "success") return result;
      outcome = `<@${user}> is out of jail.`;
      break;
    }
    case "unjail":
      outcome = `To jail <@${user}> again, use \`/jail add\`.`;
      break;
    case "clearwarnings":
      for (const w of (data ?? []) as Case[]) {
        await env.DB.prepare("INSERT OR IGNORE INTO cases (id, guild_id, user_id, mod_id, action, reason, created_at, expires_at) VALUES (?, ?, ?, ?, 'warn', ?, ?, ?)")
          .bind(w.id, guild, user, w.mod_id, w.reason, w.created_at, w.expires_at ?? null).run();
      }
      outcome = `Restored the warnings of <@${user}>.`;
      break;
    default:
      outcome = `Removed the warning from <@${user}>.`;
  }
  await env.DB.prepare("DELETE FROM cases WHERE id = ?").bind(id).run();
  return ok(`Case ${id} (${found.action}) reverted and deleted. ${outcome}`);
}

const ACTIONS: Record<string, string> = {
  ban: "Ban", softban: "Softban", jail: "Jail", unjail: "Released from jail", unban: "Unban", kick: "Kick", timeout: "Timeout (mute)", untimeout: "Timeout removed", warn: "Warning", clearwarnings: "Warnings cleared",
};

async function viewCase(env: Env, guild: string, id: string): Promise<Result> {
  const c = await env.DB.prepare("SELECT * FROM cases WHERE id = ? AND guild_id = ?").bind(id, guild).first<Case>();
  if (!c) return no(`There is no case ${id.slice(0, 12)}. Reverted cases are deleted.`);
  const [member, mod] = await Promise.all([api<User>(env, "GET", `/users/${c.user_id}`), api<User>(env, "GET", `/users/${c.mod_id}`)]);
  const data = c.data ? JSON.parse(c.data) : null;
  const name = (u: User) => u.username.replaceAll("_", "\\_");
  const details = [
    `**When:** <t:${c.created_at}:F> (<t:${c.created_at}:R>)`,
    ...(c.action === "warn" ? [`**Expires:** ${c.expires_at ? `<t:${c.expires_at}:F> (<t:${c.expires_at}:R>)${c.expires_at <= now() ? ", already expired" : ""}` : "never"}`] : []),
    ...(c.action === "clearwarnings" && Array.isArray(data) ? [`**Warnings removed:** ${data.length}`] : []),
    ...(data?.previous ? [`**Earlier timeout ran until:** <t:${Math.floor(Date.parse(data.previous) / 1000)}:f>`] : []),
  ];
  return {
    kind: "plain",
    title: `Case ${c.id}`,
    text: `**Action:** ${ACTIONS[c.action] ?? c.action}\n**Member:** <@${c.user_id}> (${name(member)})\n**Moderator:** <@${c.mod_id}> (${name(mod)})`,
    thumb: avatarUrl(member),
    blocks: [`**Reason:** ${c.reason.slice(0, 1000)}`, details.join("\n")],
    footer: `User ID: ${c.user_id}`,
  };
}

const PAGE = 5;

const PERIODS: Record<string, [string, number]> = { daily: ["last 24 hours", 86400], weekly: ["last 7 days", 7 * 86400] };

/** Every case in the server over a day or a week. */
export async function historyPage(env: Env, guild: string, period: string, page: number): Promise<Result> {
  const [label, seconds] = PERIODS[period] ?? PERIODS.daily;
  const since = now() - seconds;
  const { results: kinds } = await env.DB.prepare("SELECT action, COUNT(*) AS n FROM cases WHERE guild_id = ? AND created_at > ? GROUP BY action ORDER BY n DESC")
    .bind(guild, since).all<{ action: string; n: number }>();
  const total = kinds.reduce((sum, k) => sum + k.n, 0);
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const at = Math.min(Math.max(page, 0), pages - 1);
  const { results } = await env.DB.prepare("SELECT * FROM cases WHERE guild_id = ? AND created_at > ? ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?")
    .bind(guild, since, PAGE, at * PAGE).all<Case>();
  const list = results.map((c) =>
    `**${ACTIONS[c.action] ?? c.action}** (Case: ${c.id})\n> <@${c.user_id}> by <@${c.mod_id}> <t:${c.created_at}:R>\n> ${c.reason.slice(0, 200).replaceAll("\n", " ")}`);
  return {
    kind: "plain",
    title: `Moderation history: ${label}`,
    text: list.join("\n\n") || "No moderation cases.",
    blocks: total ? [kinds.map((k) => `${ACTIONS[k.action] ?? k.action}: **${k.n}**`).join(" • ")] : undefined,
    footer: `${total} case(s) • Page ${at + 1}/${pages}`,
    components: pager(at, pages, (p) => `hist:${period}:${p}`),
    tip: sometimes(env),
  };
}

export function historyButton(env: Env, ctx: ExecutionContext, i: Interaction): Response | Promise<Response> {
  if (!has(env, i, PERMISSIONS.history)) return reply("You don't have permission to use that.");
  const [, period, page] = i.data!.custom_id!.split(":");
  return defer(env, ctx, i, () => historyPage(env, i.guild_id!, period, Number(page)), { button: true });
}

export async function warningsPage(env: Env, guild: string, user: string, page: number): Promise<Result> {
  const active = "guild_id = ? AND user_id = ? AND action = 'warn' AND (expires_at IS NULL OR expires_at > ?)";
  const time = now();
  const count = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM cases WHERE ${active}`).bind(guild, user, time).first<{ n: number }>())!.n;
  const pages = Math.max(1, Math.ceil(count / PAGE));
  const at = Math.min(Math.max(page, 0), pages - 1);
  const { results } = await env.DB.prepare(`SELECT * FROM cases WHERE ${active} ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?`)
    .bind(guild, user, time, PAGE, at * PAGE).all<Case>();
  const info = await api<User>(env, "GET", `/users/${user}`);
  const list = results.map((w, n) =>
    `**${at * PAGE + n + 1}.** WARN (Case: ${w.id})\n> **Reason:** ${w.reason.slice(0, 300).replaceAll("\n", " ")}\n> **Moderator:** <@${w.mod_id}>\n> **Date:** <t:${w.created_at}:F>\n> **Expires:** ${w.expires_at ? `<t:${w.expires_at}:R>` : "never"}`);
  return {
    kind: "plain",
    title: `Warnings: ${info.username}`,
    text: list.join("\n\n") || "No active warnings.",
    footer: `Page ${at + 1}/${pages}`,
    recent: at === 0 ? await recent(env, guild, user) : undefined,
    tip: sometimes(env),
    components: pager(at, pages, (p) => `warns:${user}:${p}`),
  };
}

export function warningsButton(env: Env, ctx: ExecutionContext, i: Interaction): Response | Promise<Response> {
  if (!has(env, i, PERM.MODERATE)) return reply("You don't have permission to use that.");
  const [, user, page] = i.data!.custom_id!.split(":");
  return defer(env, ctx, i, () => warningsPage(env, i.guild_id!, user, Number(page)), { button: true });
}

async function modStats(env: Env, guild: string, moderator: string): Promise<Result> {
  const rows: [string, string[]][] = [["Mutes", ["timeout"]], ["Bans", ["ban"]], ["Kicks", ["kick"]], ["Warns", ["warn"]], ["Total", ["timeout", "ban", "kick", "warn"]]];
  const periods: [string, number][] = [["last 7 days", now() - 7 * 86400], ["last 30 days", now() - 30 * 86400], ["all time", 0]];
  const { results } = await env.DB.prepare("SELECT action, created_at FROM cases WHERE guild_id = ? AND mod_id = ?").bind(guild, moderator).all<Case>();
  const info = await api<User>(env, "GET", `/users/${moderator}`);
  const count = (actions: string[], since: number) => results.filter((c) => actions.includes(c.action) && c.created_at >= since).length;
  return {
    kind: "plain",
    title: "Moderation Statistics",
    text: `**${info.username.replaceAll("_", "\\_")}**`,
    thumb: avatarUrl(info),
    blocks: rows.map(([label, actions]) => `**${label}**\n${periods.map(([period, since]) => `${period[0].toUpperCase() + period.slice(1)}: **${count(actions, since)}**`).join(" • ")}`),
    footer: `ID: ${moderator}`,
    timestamp: new Date().toISOString(),
    tip: sometimes(env),
  };
}

export function moderationCommand(env: Env, ctx: ExecutionContext, i: Interaction): Response | Promise<Response> {
  const name = i.data!.name;
  if (PERMISSIONS[name] !== 0n && !has(env, i, PERMISSIONS[name])) return reply("You don't have permission to use that.");
  const o = optionMap(i.data!.options);
  const guild = i.guild_id!;
  const channel = i.channel_id!;
  const user: string = o.user ?? o.user_id;
  const reason: string = o.reason ?? "No reason given";

  const username = i.data!.resolved?.users?.[user]?.username;
  const who = username ? username.replace(/([_*~`|\\])/g, "\\$1") : `<@${user}>`;
  const did = (what: string) => `***Successfully ${what}${what.endsWith(".") ? "" : "."}***`;

  return defer(env, ctx, i, async () => {
    const finish = async (result: Result, why?: string) => {
      await logCase(env, i, result, why);
      return result;
    };
    const id = newCaseId();
    /** Saves the case and reports it together with the user's recent history. */
    const record = async (text: string, { data, expires = null, told }: { data?: unknown; expires?: number | null; told?: boolean } = {}) => {
      await addCase(env, i, id, user, name, reason, data, expires);
      const result = await finish(ok(`${text} (Case: ${id}).${told === false ? "\nI couldn't DM them." : ""}`), o.user || o.user_id ? reason : undefined);
      return { ...result, recent: await recent(env, guild, user, id) };
    };
    const tell = (what: string) => dm(env, guild, user, `${what}\n**Reason:** ${reason}\nCase: ${id}`);
    /** Bans and kicks are announced first, because afterwards the DM can no longer be delivered. */
    const tellThen = async (what: string, action: () => Promise<unknown>, after = "") => {
      const told = await dm(env, guild, user, `${what}\n**Reason:** ${reason}\nCase: ${id}${after}`);
      try {
        await action();
      } catch (err) {
        if (told) await dm(env, guild, user, "Correction: that action in {server} did not go through.");
        throw err;
      }
      return told;
    };
    if (["ban", "kick", "timeout", "untimeout", "warn", "clearwarnings"].includes(name)) {
      const why = await blocked(env, i, user, ["ban", "kick", "timeout"].includes(name));
      if (why) return { ...no(why), recent: await recent(env, guild, user) };
    }

    switch (name) {
      case "ban": {
        const appeal = (await appealConfig(env, guild)).enabled ? `\nYou can appeal here: ${appealLink(env, guild)}` : "";
        const told = await tellThen("You were **banned** from {server}.", () =>
          api(env, "PUT", `/guilds/${guild}/bans/${user}`, { delete_message_seconds: (o.delete_days ?? 0) * 86400 }, reason), appeal);
        return record(did(`banned ${who}`), { told });
      }
      case "unban":
        await api(env, "DELETE", `/guilds/${guild}/bans/${user}`, undefined, reason);
        return record(did(`unbanned ${who}`));
      case "kick": {
        const told = await tellThen("You were **kicked** from {server}.", () => api(env, "DELETE", `/guilds/${guild}/members/${user}`, undefined, reason));
        return record(did(`kicked ${who}`), { told });
      }
      case "timeout": {
        const previous = await timeoutOf(env, guild, user);
        await api(env, "PATCH", `/guilds/${guild}/members/${user}`, { communication_disabled_until: new Date(Date.now() + o.minutes * 60_000).toISOString() }, reason);
        const told = await tell(`You were **muted** (timed out) in {server} for ${o.minutes} minutes.`);
        return record(did(`timed out ${who} for ${o.minutes} minutes`), { data: { previous }, told });
      }
      case "untimeout": {
        const previous = await timeoutOf(env, guild, user);
        if (!previous) return { ...no(`<@${user}> isn't timed out.`), recent: await recent(env, guild, user) };
        await api(env, "PATCH", `/guilds/${guild}/members/${user}`, { communication_disabled_until: null }, reason);
        return record(did(`removed the timeout from ${who}`), { data: { previous } });
      }
      case "warn": {
        const days = await warnDays(env, guild);
        const expires = days ? now() + days * 86400 : null;
        const told = await tell(`You were **warned** in {server}.${expires ? ` This warning expires <t:${expires}:R>.` : ""}`);
        return record(did(`warned ${who}`), { expires, told });
      }
      case "setnick": {
        if (user !== i.member!.user.id) {
          const why = await blocked(env, i, user, true);
          if (why) return no(why);
        }
        const nick = String(o.nickname).trim();
        const clear = nick.toLowerCase() === "reset";
        await api(env, "PATCH", `/guilds/${guild}/members/${user}`, { nick: clear ? null : nick }, `Nickname changed by ${i.member!.user.id}`);
        return finish(ok(clear ? `Reset the nickname of <@${user}>.` : `Changed the nickname of <@${user}> to **${nick.replaceAll("*", "\\*")}**.`));
      }
      case "warnexpiry":
        await env.DB.prepare("INSERT INTO mod_config (guild_id, warn_days) VALUES (?, ?) ON CONFLICT (guild_id) DO UPDATE SET warn_days = excluded.warn_days")
          .bind(guild, o.days).run();
        return finish(ok(o.days ? `New warnings will expire after ${o.days} days.` : "New warnings will never expire."));
      case "automod": {
        const result = await automod(env, guild, o.state === "on", o.swearing !== "allow");
        return result.kind === "success" ? finish(result) : result;
      }
      case "createrole":
      case "deleterole":
      case "addrole":
      case "delrole":
      case "moverole":
      case "roleall":
      case "rolebots": {
        const result = await roleCommand(env, i);
        return result.kind === "fail" ? result : finish(result);
      }
      case "history":
        return historyPage(env, guild, i.data!.options![0].name, 0);
      case "view":
        return viewCase(env, guild, String(optionMap(i.data!.options![0].options).case_id).trim().toLowerCase());
      case "warnings":
        return warningsPage(env, guild, user, 0);
      case "modstats":
        return modStats(env, guild, user);
      case "clearwarnings": {
        const { results } = await env.DB.prepare("SELECT * FROM cases WHERE guild_id = ? AND user_id = ? AND action = 'warn'").bind(guild, user).all<Case>();
        if (!results.length) return note(`<@${user}> has no warnings.`);
        await env.DB.prepare("DELETE FROM cases WHERE guild_id = ? AND user_id = ? AND action = 'warn'").bind(guild, user).run();
        return record(did(`cleared ${results.length} warnings of ${who}`), { data: results });
      }
      case "revert-case": {
        const result = await revert(env, i, o.case_id);
        return result.kind === "success" ? finish(result) : result;
      }
      case "purge": {
        const messages = await api<{ id: string }[]>(env, "GET", `/channels/${channel}/messages?limit=${o.amount}${i.prefix ? `&before=${i.prefix.messageId}` : ""}`);
        // Discord only bulk-deletes messages younger than 14 days; the ID holds the creation time.
        const cutoff = Date.now() - 14 * 86400_000 + 60_000;
        const ids = messages.map((m) => m.id).filter((id) => Number(BigInt(id) >> 22n) + 1420070400000 > cutoff);
        if (ids.length === 1) await api(env, "DELETE", `/channels/${channel}/messages/${ids[0]}`, undefined, reason);
        else if (ids.length) await api(env, "POST", `/channels/${channel}/messages/bulk-delete`, { messages: ids }, reason);
        return finish(ok(`Deleted ${ids.length} messages in <#${channel}>.`));
      }
      case "slowmode":
        await api(env, "PATCH", `/channels/${channel}`, { rate_limit_per_user: o.seconds }, reason);
        return finish(ok(o.seconds ? `Slowmode in <#${channel}> is now ${o.seconds}s.` : `Slowmode is off in <#${channel}>.`));
      case "lock":
      case "unlock": {
        const info = await api<{ permission_overwrites?: { id: string; allow: string; deny: string }[] }>(env, "GET", `/channels/${channel}`);
        const old = info.permission_overwrites?.find((p) => p.id === guild); // @everyone
        let allow = BigInt(old?.allow ?? "0");
        let deny = BigInt(old?.deny ?? "0");
        allow &= ~PERM.SEND;
        deny = name === "lock" ? deny | PERM.SEND : deny & ~PERM.SEND;
        // Keep the bot able to answer in a channel it locks.
        if (name === "lock") {
          await api(env, "PUT", `/channels/${channel}/permissions/${env.DISCORD_APPLICATION_ID}`, { type: 1, allow: String(PERM.SEND) }, reason);
        }
        await api(env, "PUT", `/channels/${channel}/permissions/${guild}`, { type: 0, allow: String(allow), deny: String(deny) }, reason);
        return finish(ok(`${name === "lock" ? "Locked" : "Unlocked"} <#${channel}>.`));
      }
      default: // modlog
        await env.DB.prepare("INSERT INTO mod_config (guild_id, log_channel_id) VALUES (?, ?) ON CONFLICT (guild_id) DO UPDATE SET log_channel_id = excluded.log_channel_id")
          .bind(guild, o.channel).run();
        return ok(`Moderation actions will be logged in <#${o.channel}>.`);
    }
  });
}
