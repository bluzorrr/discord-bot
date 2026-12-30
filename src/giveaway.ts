/** /gw: commands, the preview and its editor, and the buttons on giveaway messages. */
import { type Env, type Interaction, type Result, type Option, api, embeds, body, forEdit, V2, defer, reply, has, isOwner, ok, no, note, optionMap, PERM, DANGEROUS } from "./discord.ts";
import { type Bonus, type Giveaway, preview, button, row, duration as spell } from "./gwview.ts";
import { mention } from "./blocks.ts";
import { PREVIEW_SECONDS, type Draft } from "./gwstore.ts";
import { gateway } from "./leveling.ts";

const MAX_DURATION = 60 * 86400;

/** "90s", "10m", "2h", "3d", "1d12h" into seconds. */
export function parseDuration(text: string): number | null {
  const clean = text.toLowerCase().replaceAll(" ", "");
  if (!/^(\d+[smhdw])+$/.test(clean)) return null;
  const unit: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 };
  const total = [...clean.matchAll(/(\d+)([smhdw])/g)].reduce((sum, [, n, u]) => sum + Number(n) * unit[u], 0);
  return total >= 30 && total <= MAX_DURATION ? total : null;
}

const imageUrl = (text: string) => (/^https:\/\/\S{1,500}$/.test(text) ? text : null);

async function canHost(env: Env, i: Interaction): Promise<boolean> {
  if (has(env, i, PERM.MANAGE_GUILD)) return true;
  const hosts = await gateway(env).gwHosts(i.guild_id!);
  return i.member!.roles.some((r) => hosts.includes(r));
}

/** Winners get this role automatically, so it must be harmless and below whoever chose it. */
async function unsafeRole(env: Env, i: Interaction, id: string): Promise<string | null> {
  const guild = await api<{ owner_id: string; roles: { id: string; position: number; permissions: string; managed: boolean }[] }>(env, "GET", `/guilds/${i.guild_id}`);
  const role = guild.roles.find((r) => r.id === id);
  if (!role || id === i.guild_id || role.managed) return "Pick a normal role as the winner role.";
  if ((BigInt(role.permissions) & DANGEROUS) !== 0n) return "The winner role can't have moderation or admin permissions.";
  const top = Math.max(0, ...guild.roles.filter((r) => i.member!.roles.includes(r.id)).map((r) => r.position));
  if (!isOwner(env, i) && guild.owner_id !== i.member!.user.id && role.position >= top) return "The winner role has to be below your highest role.";
  return null;
}

const respond = (type: 4 | 7, result: Result, components: unknown[] = [], flags = 0, v2 = result.kind === "plain") => {
  const made = body({ ...result, components }, v2);
  const data = { ...made, flags: flags | (made.flags ?? 0) };
  return Response.json({ type, data: type === 7 ? forEdit(data) : data });
};
/** Only the person who clicked sees this. */
const quiet = (result: Result, components: unknown[] = []) => respond(4, result, components, 64);

const expires = (g: Giveaway) => g.created + PREVIEW_SECONDS;
const shown = (g: Giveaway) => preview(g, expires(g));

const EXTRA_HELP = "Pick up to 5 roles that should get extra entries.";
function roleSetup(g: Giveaway): { result: Result; components: unknown[] } {
  return {
    result: note(g.roles.length ? `Roles picked: ${g.roles.map((r) => `<@&${r.id}>`).join(", ")}\nNow press **Set entries**.` : EXTRA_HELP),
    components: [
      row({ type: 6, custom_id: `gw:roles:${g.id}`, placeholder: "Choose roles", min_values: 0, max_values: 5 }),
      row(button(1, "Set entries", `gw:entries:${g.id}`, undefined, !g.roles.length), button(2, "Skip", `gw:skip:${g.id}`)),
    ],
  };
}

export async function giveawayCommand(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  const bot = gateway(env);
  const guild = i.guild_id!;
  const first = i.data!.options![0];

  if (first.name === "blacklists") {
    if (!(await canHost(env, i))) return reply("You need the Manage Server permission or a giveaway host role.");
    const list = await bot.blockList(guild, "giveaways");
    return reply(list.length ? `**Giveaway blacklist**\n${list.map(mention).join("\n")}`.slice(0, 3900) : "Nothing is blacklisted.", "plain");
  }

  if (["host", "blacklist"].includes(first.name)) {
    if (!has(env, i, PERM.MANAGE_GUILD)) return reply("You need the Manage Server permission.");
    if (first.name === "host") {
      const role: string = optionMap(first.options![0].options).role;
      if (role === guild) return reply("Pick a role other than @everyone.");
      const added = await bot.gwToggleHost(guild, role);
      return reply(added ? `<@&${role}> can now host giveaways. Run this again to remove it.` : `<@&${role}> can no longer host giveaways.`, "success");
    }
    const o = optionMap(first.options);
    if (!o.user && !o.role && !o.channel) return reply("Choose a user, a role or a channel.");
    if (o.role === guild) return reply("Pick a role other than @everyone.");
    const lines: string[] = [];
    for (const [kind, target] of [["user", o.user], ["role", o.role], ["channel", o.channel]] as const) {
      if (!target) continue;
      const added = !(await bot.isBlocked(guild, "giveaways", { user: target, roles: [target], channel: target }));
      if (!(await bot.blockSet(guild, "giveaways", kind, target, added))) {
        lines.push("The blacklist is full. Remove something first.");
        continue;
      }
      const name = mention({ kind, target });
      const effect = kind === "channel" ? `Giveaways can't be posted in ${name} and messages there don't count.` : `${name} can't win or enter giveaways now.`;
      lines.push(added ? `${effect} Run this again to undo it.` : `${name} is off the blacklist.`);
    }
    return reply(lines.join("\n"), "success");
  }

  if (!(await canHost(env, i))) return reply("You need the Manage Server permission or a giveaway host role.");
  const o = optionMap(first.options);

  if (first.name === "template") {
    const row = await env.DB.prepare("SELECT data FROM gw_templates WHERE guild_id = ? AND name = ?").bind(guild, String(o.name).trim().toLowerCase()).first<{ data: string }>();
    if (!row) return reply("There's no template with that name. Make one in the web dashboard.");
    const t = JSON.parse(row.data);
    if (t.winner_role) {
      // The role was approved by whoever saved the template; it still has to be harmless today.
      const { roles } = await api<{ roles: { id: string; permissions: string; managed: boolean }[] }>(env, "GET", `/guilds/${guild}`);
      if (!roles.some((r) => r.id === t.winner_role && !r.managed && (BigInt(r.permissions) & DANGEROUS) === 0n)) return reply("The template's winner role can't be given out any more.");
    }
    const g = await bot.gwDraft({
      ...t, guild_id: guild, creator_id: i.member!.user.id, host_id: i.member!.user.id,
      channel_id: o.channel ?? t.channel_id ?? i.channel_id!, prize: String(o.prize ?? t.prize).slice(0, 200),
      roles: [], thumbnail: null, claim: 0, custom: {},
    });
    return Response.json({ type: 4, data: shown(g) });
  }
  if (first.name === "create") {
    const length = parseDuration(String(o.duration));
    if (!length) return reply("Write the duration like `10m`, `2h`, `3d` or `1d12h` (30 seconds to 60 days).");
    let thumbnail: string | null = null;
    if (o.thumbnail) {
      const file = i.data!.resolved?.attachments?.[o.thumbnail];
      if (!file?.content_type?.startsWith("image/")) return reply("The thumbnail has to be an image.");
      thumbnail = file.url;
    }
    if (o.winner_role) {
      const why = await unsafeRole(env, i, o.winner_role);
      if (why) return reply(why);
    }
    const g = await bot.gwDraft({
      guild_id: guild, channel_id: o.channel ?? i.channel_id!, creator_id: i.member!.user.id, host_id: o.host ?? i.member!.user.id,
      prize: String(o.prize).slice(0, 200), winners: o.winners, duration: length,
      dm_winner: o.dm_winner === "on", dm_host: o.dm_hoster === "on", daily: o.daily_messages ?? 0, server_tag: o.require_server_tag === "on",
      roles: [], required_role: o.required_role ?? null, bypass_role: o.bypass_role ?? null, winner_role: o.winner_role ?? null,
      thumbnail, claim: 0, custom: {},
    });
    if (o.role_entries !== "on") return Response.json({ type: 4, data: shown(g) });
    const setup = roleSetup(g);
    return respond(4, setup.result, setup.components);
  }
  if (first.name === "delete") {
    return defer(env, ctx, i, async () => {
      const gone = await bot.gwDelete(guild, String(o.giveaway));
      if (!gone) return no("There is no active giveaway with that ID.");
      if (gone.message_id) await api(env, "DELETE", `/channels/${gone.channel_id}/messages/${gone.message_id}`).catch((err) => console.error(err));
      return ok(`Deleted the giveaway for **${gone.prize}**. No winners were picked.`);
    });
  }
  return defer(env, ctx, i, async () => { // reroll
    const picked = await bot.gwReroll(guild, String(o.giveaway), o.winners ?? 1);
    if (picked === null) return no("There is no ended giveaway with that ID.");
    return picked ? ok(`Rerolled ${picked} new ${picked === 1 ? "winner" : "winners"}.`) : no("Everyone who entered has already won, or can't win.");
  });
}

/** Fills the giveaway list while someone types /gw delete or /gw reroll. */
export async function giveawayAutocomplete(env: Env, i: Interaction): Promise<Response> {
  const sub = i.data!.options![0];
  let choices: { name: string; value: string }[] = [];
  if (sub.name === "template" && (await canHost(env, i))) {
    const typed = String(sub.options?.find((o: Option) => o.focused)?.value ?? "").toLowerCase();
    const { results } = await env.DB.prepare("SELECT name FROM gw_templates WHERE guild_id = ? ORDER BY name").bind(i.guild_id).all<{ name: string }>();
    choices = results.filter((t) => t.name.includes(typed)).slice(0, 25).map((t) => ({ name: t.name, value: t.name }));
  } else if (await canHost(env, i)) {
    const typed = String(sub.options?.find((o: Option) => o.focused)?.value ?? "").toLowerCase();
    const found = await gateway(env).gwList(i.guild_id!, sub.name === "delete" ? "active" : "ended");
    choices = found
      .map((g) => ({ name: `${g.prize.slice(0, 80)} (${g.id})`, value: g.id }))
      .filter((c) => c.name.toLowerCase().includes(typed))
      .slice(0, 25);
  }
  return Response.json({ type: 8, data: { choices } });
}

const input = (custom_id: string, label: string, value: string, max_length: number, { required = true, long = false } = {}) =>
  row({ type: 4, style: long ? 2 : 1, custom_id, label, ...(value && { value }), max_length, required });
const modal = (custom_id: string, title: string, components: unknown[]) => Response.json({ type: 9, data: { custom_id, title, components } });
const choose = (custom_id: string, placeholder: string, options: [string, string, string][]) =>
  row({ type: 3, custom_id, placeholder, options: options.map(([value, label, description]) => ({ value, label, description })) });

const editMenu = (g: Giveaway, done?: string) => ({
  result: note(`${done ? `${done}\n` : ""}Select what you want to edit:`),
  components: [
    choose(`gw:menu:${g.id}:a`, "Giveaway", [
      ["prize", "Prize", g.prize.slice(0, 90)], ["winners", "Winners", String(g.winners)], ["duration", "Duration", spell(g.duration)],
      ["channel", "Channel", "Where it gets posted"], ["host", "Host", "Who it says hosted it"], ["thumbnail", "Thumbnail", g.thumbnail ? "Set" : "None"],
    ]),
    choose(`gw:menu:${g.id}:b`, "Requirements and rewards", [
      ["extra", "Extra entries", `${g.roles.length} roles`], ["required_role", "Required role", "Needed to enter"],
      ["bypass_role", "Bypass role", "Skips the requirements"], ["winner_role", "Winner role", "Given to winners"],
      ["daily", "Daily messages", String(g.daily || "Off")], ["server_tag", "Require server tag", g.server_tag ? "On (click to turn off)" : "Off (click to turn on)"],
      ["dm_winner", "DM winners", g.dm_winner ? "On (click to turn off)" : "Off (click to turn on)"],
      ["dm_host", "DM host", g.dm_host ? "On (click to turn off)" : "Off (click to turn on)"],
    ]),
  ],
});

/** Buttons, menus and forms. Their IDs look like gw:action:giveaway:extra. */
export async function giveawayComponent(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  const bot = gateway(env);
  const guild = i.guild_id!;
  const user = i.member!.user;
  const [, action, id, extra] = i.data!.custom_id!.split(":");

  if (action === "enter") {
    // Older payloads may leave primary_guild out, so ask for it only when it matters.
    let identity = user.primary_guild;
    if (identity === undefined && (await bot.gwGet(guild, id))?.server_tag) {
      identity = (await api<{ primary_guild?: typeof identity }>(env, "GET", `/users/${user.id}`)).primary_guild;
    }
    const result = await bot.gwEnter(guild, id, user.id, i.member!.roles, !!identity?.identity_enabled && identity.identity_guild_id === guild);
    if (result.refresh) {
      const { path, message } = result.refresh;
      ctx.waitUntil(api(env, "PATCH", path, message).catch((err) => console.error(err)));
    }
    return quiet({ kind: result.good ? "success" : "fail", text: result.text });
  }
  if (action === "claim") {
    const result = await bot.gwClaim(guild, id, user.id);
    return quiet({ kind: result.good ? "success" : "fail", text: result.text });
  }
  if (action === "people") {
    const found = await bot.gwPeople(guild, id, Number(extra));
    if (!found) return quiet(no("That giveaway is gone."));
    const text = found.rows.map((r) => `<@${r.user_id}>${r.weight > 1 ? ` (${r.weight} entries)` : ""}`).join("\n") || "Nobody has entered yet.";
    const nav = found.pages < 2 ? [] : [row(
      button(2, "", `gw:people:${id}:${found.page - 1}`, "◀️", found.page <= 0),
      button(2, "", `gw:people:${id}:${found.page + 1}`, "▶️", found.page >= found.pages - 1),
    )];
    const result: Result = { kind: "plain", title: `Participants (${found.total})`, text, footer: `Page ${found.page + 1}/${found.pages}` };
    // The first click opens a private list; the arrows then turn its pages.
    return respond(i.message?.flags && i.message.flags & 64 ? 7 : 4, result, nav, 64);
  }

  // Everything below changes a preview, which only its creator may do.
  const onV2 = !!((i.message?.flags ?? 0) & V2);
  /** Replaces the message the button is on, keeping its kind. */
  const swap = (result: Result, components: unknown[] = [], flags = 0) => respond(7, result, components, flags, onV2);
  let g = await bot.gwGet(guild, id);
  if (!g || g.state !== "draft" || expires(g) < Date.now() / 1000) return swap(no("That preview has expired. Run the command again."));
  if (user.id !== g.creator_id && !isOwner(env, i)) return quiet(no("Only the person setting up this giveaway can do that."));

  /** Saves a change and shows it, wherever it was made from. */
  const change = async (changes: Partial<Draft>, done = "Updated.") => {
    const next = (await bot.gwUpdate(guild, id, changes))!;
    // Made in the private edit panel: refresh the preview message too.
    if (i.message?.flags && i.message.flags & 64) {
      if (next.preview) ctx.waitUntil(api(env, "PATCH", next.preview, shown(next)).catch((err) => console.error(err)));
      const menu = editMenu(next, done);
      return respond(7, menu.result, menu.components, 64);
    }
    return Response.json({ type: 7, data: forEdit(shown(next)) });
  };
  const values = i.data!.values ?? [];
  const typed: Record<string, string> = Object.fromEntries((i.data!.components ?? []).flatMap((c) => c.components).map((c) => [c.custom_id, c.value.trim()]));

  switch (action) {
    case "cancel":
      await bot.gwDelete(guild, id, "draft");
      return swap(note("Giveaway cancelled."));
    case "edit": {
      await bot.gwUpdate(guild, id, { preview: `/channels/${i.channel_id}/messages/${i.message!.id}` });
      const menu = editMenu(g);
      return quiet(menu.result, menu.components);
    }
    case "menu": {
      const field = values[0];
      if (field === "prize") return modal(`gw:set:${id}:prize`, "Prize", [input("v", "What can be won", g.prize, 200)]);
      if (field === "winners") return modal(`gw:set:${id}:winners`, "Winners", [input("v", "How many (1-20)", String(g.winners), 2)]);
      if (field === "duration") return modal(`gw:set:${id}:duration`, "Duration", [input("v", "Like 10m, 2h, 3d or 1d12h", "", 20)]);
      if (field === "daily") return modal(`gw:set:${id}:daily`, "Daily messages", [input("v", "Messages needed today (0 = off)", String(g.daily), 4)]);
      if (field === "thumbnail") return modal(`gw:set:${id}:thumbnail`, "Thumbnail", [input("v", "Image link (empty = none)", g.thumbnail ?? "", 500, { required: false })]);
      if (field === "server_tag" || field === "dm_winner" || field === "dm_host") return change({ [field]: !g[field] });
      if (field === "extra") {
        const setup = roleSetup(g);
        return respond(7, setup.result, setup.components, 64);
      }
      const type = field === "channel" ? 8 : field === "host" ? 5 : 6;
      return respond(7, note(type === 6 ? "Choose a role, or clear it to remove the setting." : `Choose the ${field}.`), [
        row({ type, custom_id: `gw:pick:${id}:${field}`, min_values: type === 6 ? 0 : 1, max_values: 1, ...(type === 8 && { channel_types: [0, 5] }) }),
      ], 64);
    }
    case "pick": {
      const picked = values[0] ?? null;
      if (extra === "channel") return change({ channel_id: picked! });
      if (extra === "host") return change({ host_id: picked! });
      if (picked === guild) return change({}, "@everyone can't be used there.");
      if (extra === "winner_role" && picked) {
        const why = await unsafeRole(env, i, picked);
        if (why) return change({}, why);
      }
      return change({ [extra]: picked });
    }
    case "set": {
      const v = typed.v ?? "";
      if (extra === "prize" && v) return change({ prize: v });
      if (extra === "winners" && /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 20) return change({ winners: Number(v) });
      if (extra === "duration" && parseDuration(v)) return change({ duration: parseDuration(v)! });
      if (extra === "daily" && /^\d+$/.test(v) && Number(v) <= 1000) return change({ daily: Number(v) });
      if (extra === "thumbnail" && (!v || imageUrl(v))) return change({ thumbnail: imageUrl(v) });
      return quiet(no("That value doesn't work. Try again."));
    }
    case "custom":
      return modal(`gw:customform:${id}`, "Customize message", [
        input("title", "Title", g.custom.title ?? g.prize, 256),
        input("text", "First line of the giveaway", g.custom.text ?? "Click 🎉 button to enter!", 1000, { long: true }),
        input("color", "Color as hex, like #ff0000", g.custom.color === undefined ? "" : `#${g.custom.color.toString(16).padStart(6, "0")}`, 7, { required: false }),
        input("content", "Message above the giveaway", g.custom.content ?? "", 500, { required: false, long: true }),
      ]);
    case "customform": {
      const color = typed.color ? /^#?([0-9a-f]{6})$/i.exec(typed.color)?.[1] : undefined;
      if (typed.color && !color) return quiet(no("The color has to look like `#ff0000`."));
      return change({ custom: {
        title: typed.title || undefined, text: typed.text || undefined, content: typed.content || undefined,
        color: color ? parseInt(color, 16) : undefined,
      } });
    }
    case "claimtime":
      return modal(`gw:claimform:${id}`, "Claim time", [input("v", "Time to claim, like 1h (0 = no claiming)", g.claim ? `${g.claim}s` : "0", 20)]);
    case "claimform": {
      const seconds = typed.v === "0" ? 0 : parseDuration(typed.v ?? "");
      if (seconds === null) return quiet(no("Write it like `30m`, `1h` or `2d`, or 0 to turn it off."));
      return change({ claim: seconds });
    }
    case "roles": {
      const names = i.data!.resolved?.roles ?? {};
      const roles: Bonus[] = values.filter((r) => r !== guild).map((r) => ({ id: r, name: names[r]?.name ?? "Role", entries: g!.roles.find((x) => x.id === r)?.entries ?? 2 }));
      g = (await bot.gwUpdate(guild, id, { roles }))!;
      if (g.preview) ctx.waitUntil(api(env, "PATCH", g.preview, shown(g)).catch((err) => console.error(err)));
      const setup = roleSetup(g);
      return respond(7, setup.result, setup.components, i.message?.flags && i.message.flags & 64 ? 64 : 0);
    }
    case "skip":
      return change({}, "Nothing else changed.");
    case "entries":
      return modal(`gw:form:${id}`, "Entries per role", g.roles.map((r) => input(r.id, r.name.slice(0, 45), String(r.entries), 3)));
    case "form": {
      const roles = g.roles.map((r) => ({ ...r, entries: Number(typed[r.id]) }));
      if (roles.some((r) => !Number.isInteger(r.entries) || r.entries < 1 || r.entries > 100)) return quiet(no("Entries must be whole numbers from 1 to 100. Press Set entries again."));
      return change({ roles });
    }
    case "start": {
      const hook = `/webhooks/${env.DISCORD_APPLICATION_ID}/${i.token}`;
      const prize = g.prize, channel = g.channel_id;
      ctx.waitUntil((async () => {
        await new Promise((r) => setTimeout(r, 600)); // Discord must get the first answer before follow-ups work
        const why = await bot.gwStart(guild, id).catch((err) => (console.error(err), "Something went wrong. Please try again."));
        if (!why) await api(env, "DELETE", `${hook}/messages/@original`).catch((err) => console.error(err));
        await api(env, "POST", hook, { embeds: embeds(why ? no(why) : ok(`Successfully started the giveaway for **${prize}** in <#${channel}>!`)), flags: 64 })
          .catch((err) => console.error(err));
      })());
      return Response.json({ type: 6 });
    }
    default:
      return quiet(no("That button belongs to an old version of the bot."));
  }
}
