/** The dashboard's module pages that manage lists: giveaways, roles, autoresponder, honeypot and appearance. */
import { type Env, api, DANGEROUS, PERM } from "./discord.ts";
import { page, escape } from "./theme.ts";
import { gateway } from "./leveling.ts";
import { parseDuration } from "./giveaway.ts";
import { duration as spell } from "./gwview.ts";
import { load, save as saveEmbed, refreshPosts, compose, filler, server as serverInfo, type Custom } from "./messages.ts";
import { choose, emojiOf, type Menu } from "./rolemenu.ts";
import { setup as setTrap, type Trap } from "./honeypot.ts";
import type { Responder } from "./autoresponder.ts";
import { channelPermissions } from "./access.ts";
import { MULTIPLIERS } from "./xp.ts";
import { LOG_GROUPS, LOG_EVENTS, type LogChannels } from "./logs.ts";
import { MAX_STICKIES } from "./sticky.ts";
import { appealConfig, appealLink, saveAppealConfig, MAX_QUESTIONS, type AppealConfig } from "./appeals.ts";
import { RAID_ACTIONS, type RaidAction, type RaidConfig } from "./antiraid.ts";
import { MAX_BLOCKS, type Area, type BlockKind } from "./blocks.ts";

export interface Role { id: string; name: string; position: number; permissions: string; managed: boolean }
export interface Channel { id: string; name: string; type: number; position: number }
export interface Panel {
  env: Env;
  guild: string;
  name: string;
  user: { id: string; username: string; roles: string[]; permissions: bigint; owner: boolean };
  roles: Role[];
  channels: Channel[];
  csrf: string;
  home: string;
  url: URL;
  form: FormData | null;
}

export interface Template {
  prize: string; winners: number; duration: number; channel_id: string | null; required_role: string | null; bypass_role: string | null;
  winner_role: string | null; daily: number; server_tag: boolean; dm_winner: boolean; dm_host: boolean;
}

export const text = (form: FormData, key: string): string => {
  const value = form.get(key);
  return typeof value === "string" ? value.replace(/\r\n/g, "\n").trim() : "";
};
const can = (p: Panel, permission: bigint) => p.user.owner || (p.user.permissions & (permission | (1n << 3n))) !== 0n;

// --- pieces of a page

export const options = (list: { id: string; name: string }[], chosen: string | null | undefined, none: string, mark = "") =>
  `<option value="">${none}</option>${list.map((c) => `<option value="${c.id}"${c.id === chosen ? " selected" : ""}>${mark}${escape(c.name)}</option>`).join("")}`;
const select = (name: string, label: string, list: string) => `<label>${label}<select name="${name}">${list}</select></label>`;
const input = (name: string, label: string, value: string | number, extra = "") =>
  `<label>${label}<input type="text" name="${name}" value="${escape(String(value))}" ${extra}></label>`;
const check = (name: string, label: string, on: boolean, value = "on") =>
  `<label class="check"><input type="checkbox" name="${name}" value="${value}"${on ? " checked" : ""}> ${label}</label>`;
const hidden = (p: Panel, fields: Record<string, string> = {}) =>
  Object.entries({ csrf: p.csrf, ...fields }).map(([k, v]) => `<input type="hidden" name="${k}" value="${escape(v)}">`).join("");
const remove = (p: Panel, path: string, fields: Record<string, string>, label = "Remove") =>
  `<form method="post" action="${path}">${hidden(p, fields)}<button class="quiet small">${label}</button></form>`;
const item = (title: string, about: string, actions: string) =>
  `<div class="item"><div><b>${title}</b><p>${about}</p></div><div class="actions">${actions}</div></div>`;

function show(p: Panel, title: string, body: string, status = 200): Response {
  const saved = p.url.searchParams.has("saved") ? `<p class="saved">Saved.</p>` : "";
  return page(title, `<p><a href="${p.home}">← ${escape(p.name)} modules</a></p>${saved}${body}`, status, p.name);
}
const problem = (p: Panel, path: string, message: string) =>
  page("Not saved", `<p>${message}</p><p><a href="${path}">← Back</a></p>`, 400, p.name);
const done = (path: string) => new Response(null, { status: 303, headers: { location: `${path}?saved=1`, "cache-control": "no-store" } });
const forbidden = (p: Panel, needed: string) => show(p, "No access", `<p>You need the <b>${needed}</b> permission for this module.</p>`, 403);

/** Roles the bot may hand out on this person's behalf: harmless, below the bot, and below their own highest. */
async function assignable(p: Panel): Promise<Role[]> {
  const me = await api<{ roles: string[] }>(p.env, "GET", `/guilds/${p.guild}/members/${p.env.DISCORD_APPLICATION_ID}`);
  const top = (ids: string[]) => Math.max(0, ...p.roles.filter((r) => ids.includes(r.id)).map((r) => r.position));
  const limit = p.user.owner ? Infinity : top(p.user.roles);
  return p.roles.filter((r) => r.id !== p.guild && !r.managed && (BigInt(r.permissions) & DANGEROUS) === 0n && r.position < top(me.roles) && r.position < limit)
    .sort((a, b) => b.position - a.position);
}

// --- blacklists, shown on the giveaway, leveling and application pages

const BLOCKED: Record<Area, string> = {
  giveaways: "They can't enter or win. Giveaways can't be posted in a listed channel, and messages there don't count.",
  leveling: "They earn no XP, and neither does anything typed in a listed channel.",
  applications: "They can't apply, and nobody can apply from a listed channel.",
};

async function memberName(p: Panel, id: string): Promise<string> {
  return api<{ username: string }>(p.env, "GET", `/users/${id}`).then((u) => u.username, () => id);
}

export async function blacklistSection(p: Panel, area: Area, path: string): Promise<string> {
  const list = await gateway(p.env).blockList(p.guild, area);
  const names = await Promise.all(list.map(async (b) => {
    if (b.kind === "role") return `@${p.roles.find((r) => r.id === b.target)?.name ?? "deleted role"}`;
    if (b.kind === "channel") return `# ${p.channels.find((c) => c.id === b.target)?.name ?? "other channel"}`;
    return `@${await memberName(p, b.target)}`;
  }));
  const rows = list.map((b, n) => item(escape(names[n]), b.kind === "user" ? "Member" : b.kind === "role" ? "Role" : "Channel",
    remove(p, path, { action: "unblock", target: b.target }))).join("");
  const roles = p.roles.filter((r) => r.id !== p.guild && !list.some((b) => b.target === r.id)).sort((a, b) => b.position - a.position);
  const channels = p.channels.filter((c) => !list.some((b) => b.target === c.id));
  return `<h2>Blacklist</h2><section class="panel"><p>${BLOCKED[area]}</p>${rows}
<form method="post" action="${path}">${hidden(p, { action: "block" })}${select("block_role", "Role", options(roles, null, "None", "@"))}${select("block_channel", "Channel", options(channels, null, "None", "# "))}
${input("block_member", "Member (username or ID)", "", `maxlength="40" autocomplete="off"`)}<button class="small">Add to blacklist</button></form></section>`;
}

/** Handles the two blacklist forms. Returns null when the form was for something else. */
export async function blacklistAction(p: Panel, area: Area, path: string): Promise<Response | null> {
  const action = p.form && text(p.form, "action");
  if (action !== "block" && action !== "unblock") return null;
  const bot = gateway(p.env);
  if (action === "unblock") {
    const found = (await bot.blockList(p.guild, area)).find((b) => b.target === text(p.form!, "target"));
    if (found) await bot.blockSet(p.guild, area, found.kind, found.target, false);
    return done(path);
  }
  const add: [BlockKind, string][] = [];
  const role = text(p.form!, "block_role");
  if (p.roles.some((r) => r.id === role && r.id !== p.guild)) add.push(["role", role]);
  const channel = text(p.form!, "block_channel");
  if (p.channels.some((c) => c.id === channel)) add.push(["channel", channel]);
  const member = text(p.form!, "block_member").replace(/^<@!?(\d+)>$/, "$1").replace(/^@/, "");
  if (member) {
    let id = /^\d{17,20}$/.test(member) ? member : undefined;
    if (!id) {
      const found = await api<{ user: { id: string; username: string } }[]>(p.env, "GET", `/guilds/${p.guild}/members/search?query=${encodeURIComponent(member)}&limit=20`)
        .catch((err) => (console.error(err), []));
      id = found.find((m) => m.user.username.toLowerCase() === member.toLowerCase())?.user.id;
    }
    if (!id) return problem(p, path, "I couldn't find that member. Use their exact username (not their display name) or their ID.");
    add.push(["user", id]);
  }
  if (!add.length) return problem(p, path, "Choose a role or a channel, or type a member.");
  if ((await bot.blockList(p.guild, area)).length + add.length > MAX_BLOCKS) return problem(p, path, `A blacklist can hold ${MAX_BLOCKS} entries. Remove one first.`);
  for (const [kind, target] of add) await bot.blockSet(p.guild, area, kind, target, true);
  return done(path);
}

// --- XP boosts, shown on the leveling page

export async function boostSection(p: Panel): Promise<string> {
  const path = `${p.home}/leveling`;
  const list = await gateway(p.env).boosts(p.guild);
  const rows = list.map((b) => {
    const name = b.kind === "role" ? `@${p.roles.find((r) => r.id === b.target)?.name ?? "deleted role"}` : `# ${p.channels.find((c) => c.id === b.target)?.name ?? "other channel"}`;
    return item(escape(name), `${b.multiplier}x XP`, remove(p, path, { action: "unboost", target: b.target }));
  }).join("");
  const roles = p.roles.filter((r) => r.id !== p.guild).sort((a, b) => b.position - a.position);
  const times = MULTIPLIERS.map((m) => `<option value="${m}"${m === 2 ? " selected" : ""}>${m}x</option>`).join("");
  const adder = (kind: "role" | "channel", title: string, list: string) =>
    `<form method="post" action="${path}">${hidden(p, { action: `boost-${kind}` })}${select("target", title, list)}${select("multiplier", "Multiplier", times)}<button class="small">Add boost</button></form>`;
  return `<h2>XP boosts</h2><section class="panel"><p>Extra XP for members with a role, or for chatting in a channel. If several apply, only the biggest counts.</p>${rows}
${adder("role", "XP Boost Role", options(roles, null, "Choose a role", "@"))}${adder("channel", "XP Boost Channel", options(p.channels, null, "Choose a channel", "# "))}</section>`;
}

/** Handles the boost forms. Returns null when the form was for something else. */
export async function boostAction(p: Panel): Promise<Response | null> {
  const action = p.form && text(p.form, "action");
  if (action !== "boost-role" && action !== "boost-channel" && action !== "unboost") return null;
  const path = `${p.home}/leveling`;
  const bot = gateway(p.env);
  const target = text(p.form!, "target");
  if (action === "unboost") {
    const found = (await bot.boosts(p.guild)).find((b) => b.target === target);
    if (found) await bot.setBoost(p.guild, found.kind, found.target, 1);
    return done(path);
  }
  const kind = action === "boost-role" ? "role" : "channel";
  const known = kind === "role" ? p.roles.some((r) => r.id === target && r.id !== p.guild) : p.channels.some((c) => c.id === target);
  if (!known) return problem(p, path, `Choose a ${kind}.`);
  const multiplier = Number(text(p.form!, "multiplier"));
  if (!MULTIPLIERS.includes(multiplier)) return problem(p, path, "Choose a multiplier from the list.");
  if (!(await bot.setBoost(p.guild, kind, target, multiplier))) return problem(p, path, "There are too many boosts. Remove one first.");
  return done(path);
}

// --- logging

const AUDIT_LOG = 1n << 7n;

export async function logging(p: Panel): Promise<Response> {
  const path = `${p.home}/logging`;
  const bot = gateway(p.env);
  const me = await api<{ roles: string[] }>(p.env, "GET", `/guilds/${p.guild}/members/${p.env.DISCORD_APPLICATION_ID}`);
  if (p.form) {
    const all = text(p.form, "all");
    const chosen: LogChannels = {};
    for (const event of LOG_EVENTS) {
      const channel = all || text(p.form, event);
      if (channel && p.channels.some((c) => c.id === channel)) chosen[event] = channel;
    }
    // Refuse a channel the bot can't post in, or the logs would vanish without a word.
    for (const channel of new Set(Object.values(chosen))) {
      const can = await channelPermissions(p.env, p.guild, channel, p.env.DISCORD_APPLICATION_ID, me.roles);
      const images = chosen.image_delete === channel;
      const needed = (1n << 10n) | PERM.SEND | (1n << 14n) | (images ? 1n << 15n : 0n);
      if (can === null || (!(can & (1n << 3n)) && (can & needed) !== needed)) {
        const label = escape(p.channels.find((c) => c.id === channel)!.name);
        return problem(p, path, `I need View Channel, Send Messages${images ? ", Attach Files" : ""} and Embed Links in <b># ${label}</b>.`);
      }
    }
    await bot.setLogChannels(p.guild, chosen);
    return done(path);
  }

  const chosen = await bot.logChannels(p.guild);
  const perms = p.roles.filter((r) => r.id === p.guild || me.roles.includes(r.id)).reduce((all, r) => all | BigInt(r.permissions), 0n);
  const warning = perms & (AUDIT_LOG | (1n << 3n)) ? "" :
    `<section class="panel"><p><b>I don't have View Audit Log.</b> Without it, role and channel changes can't be logged. Give it to my role in Server Settings.</p></section>`;
  const groups = LOG_GROUPS.map(([title, events]) => `<h2>${title}</h2><section class="panel fields">${events.map(([key, label]) =>
    select(key, label, options(p.channels, chosen[key], "Off", "# "))).join("")}</section>`).join("");
  return show(p, "Logging", `${warning}<form method="post" action="${path}">${hidden(p)}
<section class="panel">${select("all", "Send every event to one channel", options(p.channels, null, "No, choose them one by one below", "# "))}</section>
${groups}<p class="save"><button>Save changes</button></p></form>
<p>Deleted and edited messages can be logged if they were sent in the last 24 hours, after logging was turned on. Moderation actions have their own log, set on the Moderation page.</p>`);
}

// --- anti-raid

const RAID_NEEDS: Record<RaidAction, [bigint, string] | null> = {
  timeout: [PERM.MODERATE, "Timeout Members"], kick: [PERM.KICK, "Kick Members"], ban: [PERM.BAN, "Ban Members"], alert: null,
};

export async function antiraid(p: Panel): Promise<Response> {
  const path = `${p.home}/antiraid`;
  const bot = gateway(p.env);
  const me = await api<{ roles: string[] }>(p.env, "GET", `/guilds/${p.guild}/members/${p.env.DISCORD_APPLICATION_ID}`);
  const mine = p.roles.filter((r) => r.id === p.guild || me.roles.includes(r.id)).reduce((all, r) => all | BigInt(r.permissions), 0n);
  const botCan = (bit: bigint) => (mine & (bit | (1n << 3n))) !== 0n;
  const pingable = p.roles.filter((r) => r.id !== p.guild).sort((a, b) => b.position - a.position);

  if (p.form) {
    const number = (key: string) => Number(text(p.form!, key));
    const within = (n: number, low: number, high: number) => Number.isInteger(n) && n >= low && n <= high;
    const config: RaidConfig = {
      enabled: p.form.has("enabled"), pause: p.form.has("pause"),
      joins: number("joins"), seconds: number("seconds"), days: number("days"), minutes: number("minutes"),
      action: text(p.form, "action") as RaidAction,
      channel: p.channels.find((c) => c.id === text(p.form!, "channel"))?.id ?? null,
      ping: pingable.find((r) => r.id === text(p.form!, "ping"))?.id ?? null,
    };
    if (!within(config.joins, 3, 50)) return problem(p, path, "Joins must be from 3 to 50.");
    if (!within(config.seconds, 5, 120)) return problem(p, path, "Seconds must be from 5 to 120.");
    if (!within(config.days, 0, 3650)) return problem(p, path, "Account age must be from 0 to 3650 days.");
    if (!within(config.minutes, 5, 60)) return problem(p, path, "Raid mode must last 5 to 60 minutes.");
    if (!Object.hasOwn(RAID_ACTIONS, config.action)) return problem(p, path, "Pick what happens to the accounts.");
    if (config.enabled) {
      const needs = RAID_NEEDS[config.action];
      if (needs && !can(p, needs[0])) return problem(p, path, `You need <b>${needs[1]}</b> to choose that action.`);
      if (needs && !botCan(needs[0])) return problem(p, path, `Give my role <b>${needs[1]}</b> first.`);
      if (config.pause && !botCan(PERM.MANAGE_GUILD)) return problem(p, path, "Give my role <b>Manage Server</b> first, or untick pausing invites.");
      if (config.action === "alert" && !config.channel) return problem(p, path, "Choose an alert channel, or you won't hear about raids.");
      if (config.channel) {
        const here = await channelPermissions(p.env, p.guild, config.channel, p.env.DISCORD_APPLICATION_ID, me.roles);
        const needed = (1n << 10n) | PERM.SEND | (1n << 14n);
        if (here === null || (!(here & (1n << 3n)) && (here & needed) !== needed)) return problem(p, path, "I need View Channel, Send Messages and Embed Links in the alert channel.");
      }
    }
    await bot.setRaidConfig(p.guild, config);
    return done(path);
  }

  const c: RaidConfig = await bot.raidConfig(p.guild);
  const warning = (await bot.seesJoins()) ? "" :
    `<section class="panel"><p><b>I can't see members joining</b>, so anti-raid can't work yet. The bot's owner has to switch on the Server Members intent.</p></section>`;
  const actions = Object.entries(RAID_ACTIONS).map(([key, label]) => `<option value="${key}"${key === c.action ? " selected" : ""}>${label}</option>`).join("");
  return show(p, "Anti-raid", `${warning}<form method="post" action="${path}">${hidden(p)}
<section class="panel">${check("enabled", "Anti-raid is on", c.enabled)}</section>
<h2>What counts as a raid</h2><section class="panel fields">
${input("joins", "This many joins (3-50)", c.joins, `inputmode="numeric"`)}${input("seconds", "Within this many seconds (5-120)", c.seconds, `inputmode="numeric"`)}
${input("days", "Only count accounts newer than this many days (0 = all)", c.days, `inputmode="numeric"`)}</section>
<h2>What happens</h2><section class="panel fields">
${select("action", "To the accounts that joined", actions)}
${input("minutes", "Raid mode lasts this many minutes after the last join (5-60)", c.minutes, `inputmode="numeric"`)}
${check("pause", "Pause server invites during a raid", c.pause)}
${select("channel", "Alert channel", options(p.channels, c.channel, "No alerts", "# "))}
${select("ping", "Role to ping", options(pingable, c.ping, "Nobody", "@"))}</section>
<p class="save"><button>Save changes</button></p></form>
<p>While raid mode is on, newcomers get no join roles and no welcome message, unless you chose to only alert. Bots aren't counted.</p>`);
}

// --- sticky messages

export async function stickyMessages(p: Panel): Promise<Response> {
  const path = `${p.home}/sticky`;
  const bot = gateway(p.env);
  if (p.form) {
    const channel = p.channels.find((c) => c.id === text(p.form!, "channel"))?.id;
    if (text(p.form, "action") === "remove") {
      await bot.removeSticky(p.guild, text(p.form, "channel")); // only ever this server's own
      return done(path);
    }
    const message = text(p.form, "message").slice(0, 2000);
    if (!channel) return problem(p, path, "Choose a channel.");
    if (!message) return problem(p, path, "Write the message.");
    const me = await api<{ roles: string[] }>(p.env, "GET", `/guilds/${p.guild}/members/${p.env.DISCORD_APPLICATION_ID}`);
    const here = await channelPermissions(p.env, p.guild, channel, p.env.DISCORD_APPLICATION_ID, me.roles);
    const needed = (1n << 10n) | PERM.SEND | (1n << 14n);
    if (here === null || (!(here & (1n << 3n)) && (here & needed) !== needed)) return problem(p, path, "I need View Channel, Send Messages and Embed Links there.");
    if (!(await bot.setSticky(p.guild, channel, message))) return problem(p, path, `A server can have ${MAX_STICKIES} sticky messages. Remove one first.`);
    return done(path);
  }
  const all: { channel_id: string; text: string }[] = await bot.stickies(p.guild);
  const list = all.map((s) => item(`# ${escape(p.channels.find((c) => c.id === s.channel_id)?.name ?? "deleted channel")}`, escape(s.text.slice(0, 150)),
    remove(p, path, { action: "remove", channel: s.channel_id }))).join("");
  return show(p, "Sticky messages", `<section class="panel">${list || "<p>No sticky messages yet.</p>"}</section>
<h2>Add or replace one</h2><form method="post" action="${path}">${hidden(p)}<section class="panel">
${select("channel", "Channel", options(p.channels, null, "Choose a channel", "# "))}
<label>Message<textarea name="message" rows="5" maxlength="2000" required></textarea></label></section>
<p class="actions end"><button>Post sticky message</button></p></form>
<p>It moves back to the bottom a few seconds after someone writes in the channel.</p>`);
}

// --- ban appeals

export async function appeals(p: Panel): Promise<Response> {
  if (!can(p, PERM.BAN)) return forbidden(p, "Ban Members");
  const path = `${p.home}/appeals`;
  if (p.form) {
    const config: AppealConfig = {
      enabled: p.form.has("enabled"),
      channel: p.channels.find((c) => c.id === text(p.form!, "channel"))?.id ?? null,
      questions: text(p.form, "questions").split("\n").map((q) => q.trim().slice(0, 200)).filter(Boolean),
      days: Number(text(p.form, "days")),
      intro: text(p.form, "intro").slice(0, 1000),
    };
    if (!config.questions.length || config.questions.length > MAX_QUESTIONS) return problem(p, path, `Write 1 to ${MAX_QUESTIONS} questions, one per line.`);
    if (!Number.isInteger(config.days) || config.days < 0 || config.days > 365) return problem(p, path, "The wait must be from 0 to 365 days.");
    if (config.enabled) {
      if (!config.channel) return problem(p, path, "Choose the channel where your staff read appeals.");
      const me = await api<{ roles: string[] }>(p.env, "GET", `/guilds/${p.guild}/members/${p.env.DISCORD_APPLICATION_ID}`);
      const mine = p.roles.filter((r) => r.id === p.guild || me.roles.includes(r.id)).reduce((all, r) => all | BigInt(r.permissions), 0n);
      if (!(mine & (PERM.BAN | (1n << 3n)))) return problem(p, path, "Give my role <b>Ban Members</b> first.");
      const here = await channelPermissions(p.env, p.guild, config.channel, p.env.DISCORD_APPLICATION_ID, me.roles);
      const needed = (1n << 10n) | PERM.SEND | (1n << 14n);
      if (here === null || (!(here & (1n << 3n)) && (here & needed) !== needed)) return problem(p, path, "I need View Channel, Send Messages and Embed Links in that channel.");
    }
    await saveAppealConfig(p.env, p.guild, config);
    return done(path);
  }
  const c = await appealConfig(p.env, p.guild);
  const link = appealLink(p.env, p.guild);
  return show(p, "Ban appeals", `<section class="panel"><h2>Your appeal link</h2><p><a href="${link}">${escape(link)}</a></p>
<p>It is added to the DM when you ban someone with <code>/ban</code>. Share it with anyone banned another way.</p></section>
<form method="post" action="${path}">${hidden(p)}<section class="panel">
${check("enabled", "Ban appeals are on", c.enabled)}
${select("channel", "Where staff read appeals (keep it private)", options(p.channels, c.channel, "Choose a channel", "# "))}
<label>Questions, one per line (up to ${MAX_QUESTIONS})<textarea name="questions" rows="5" maxlength="1100">\n${escape(c.questions.join("\n"))}</textarea></label>
<label>Text above the form (optional)<textarea name="intro" rows="3" maxlength="1000">\n${escape(c.intro)}</textarea></label>
${input("days", "Days to wait before appealing again after a denial", c.days, `inputmode="numeric"`)}
</section><p class="save"><button>Save changes</button></p></form>
<p>Staff need Ban Members to accept or deny. Accepting unbans the person.</p>`);
}

// --- applications

export async function applications(p: Panel): Promise<Response> {
  const path = `${p.home}/applications`;
  const handled = await blacklistAction(p, "applications", path);
  if (handled) return handled;
  const { results } = await p.env.DB.prepare("SELECT name, data FROM apps WHERE guild_id = ? ORDER BY name").bind(p.guild).all<{ name: string; data: string }>();
  const list = results.map((row) => {
    const app = JSON.parse(row.data) as { open: boolean; questions: string[] };
    return item(escape(row.name), `${app.open ? "Open" : "Closed"} · ${app.questions.length} question${app.questions.length === 1 ? "" : "s"}`, "");
  }).join("");
  return show(p, "Applications", `<section class="panel">${list || "<p>No applications yet.</p>"}<p>Make and edit them in Discord with <code>/application</code>.</p></section>
${await blacklistSection(p, "applications", path)}`);
}

// --- giveaways

export async function giveaways(p: Panel): Promise<Response> {
  const path = `${p.home}/giveaways`;
  const handled = await blacklistAction(p, "giveaways", path);
  if (handled) return handled;
  const bot = gateway(p.env);
  const roles = await assignable(p);
  const anyRole = p.roles.filter((r) => r.id !== p.guild).sort((a, b) => b.position - a.position);
  const role = (list: Role[], id: string) => (list.some((r) => r.id === id) ? id : null);
  const all = (await p.env.DB.prepare("SELECT name, data FROM gw_templates WHERE guild_id = ? ORDER BY name").bind(p.guild).all<{ name: string; data: string }>()).results;
  const hosts: string[] = await bot.gwHosts(p.guild);

  if (p.form) {
    const action = text(p.form, "action");
    if (action === "add-host") {
      const id = role(anyRole, text(p.form, "role"));
      if (id && !hosts.includes(id)) await bot.gwToggleHost(p.guild, id);
    } else if (action === "remove-host") {
      if (hosts.includes(text(p.form, "role"))) await bot.gwToggleHost(p.guild, text(p.form, "role"));
    } else if (action === "delete") {
      await p.env.DB.prepare("DELETE FROM gw_templates WHERE guild_id = ? AND name = ?").bind(p.guild, text(p.form, "name")).run();
    } else {
      const name = text(p.form, "name").toLowerCase();
      const prize = text(p.form, "prize").slice(0, 200);
      const winners = Number(text(p.form, "winners"));
      const duration = parseDuration(text(p.form, "duration"));
      const daily = Number(text(p.form, "daily") || 0);
      const winnerRole = text(p.form, "winner_role");
      if (!/^[a-z0-9 _-]{1,32}$/.test(name)) return problem(p, path, "Name the template with up to 32 letters, numbers, spaces, - or _.");
      if (!prize) return problem(p, path, "Write what the prize is.");
      if (!Number.isInteger(winners) || winners < 1 || winners > 20) return problem(p, path, "Winners must be from 1 to 20.");
      if (!duration) return problem(p, path, "Write the duration like 10m, 2h, 3d or 1d12h (30 seconds to 60 days).");
      if (!Number.isInteger(daily) || daily < 0 || daily > 1000) return problem(p, path, "Daily messages must be from 0 to 1000.");
      if (winnerRole && !role(roles, winnerRole)) return problem(p, path, "That winner role can't be given out.");
      if (all.length >= 25 && !all.some((t) => t.name === name)) return problem(p, path, "A server can have 25 templates. Delete one first.");
      const template: Template = {
        prize, winners, duration, daily, winner_role: winnerRole || null,
        channel_id: p.channels.find((c) => c.id === text(p.form!, "channel"))?.id ?? null,
        required_role: role(anyRole, text(p.form, "required_role")), bypass_role: role(anyRole, text(p.form, "bypass_role")),
        server_tag: p.form.has("server_tag"), dm_winner: p.form.has("dm_winner"), dm_host: p.form.has("dm_host"),
      };
      await p.env.DB.prepare("INSERT OR REPLACE INTO gw_templates (guild_id, name, data) VALUES (?, ?, ?)").bind(p.guild, name, JSON.stringify(template)).run();
    }
    return done(path);
  }

  const editing = all.find((t) => t.name === p.url.searchParams.get("edit"));
  const t: Partial<Template> = editing ? JSON.parse(editing.data) : {};
  const hostList = hosts.map((id) => item(`@${escape(p.roles.find((r) => r.id === id)?.name ?? "deleted role")}`, "Can run giveaways",
    remove(p, path, { action: "remove-host", role: id }))).join("");
  const templates = all.map((row) => {
    const d = JSON.parse(row.data) as Template;
    return item(escape(row.name), `${escape(d.prize)} · ${d.winners} winner${d.winners === 1 ? "" : "s"} · ${spell(d.duration)}`,
      `<a class="button quiet small" href="${path}?edit=${encodeURIComponent(row.name)}">Edit</a>${remove(p, path, { action: "delete", name: row.name })}`);
  }).join("");

  return show(p, "Giveaways", `
<section class="panel"><h2>Host roles</h2><p>Members with these roles can run giveaways, as can anyone with Manage Server.</p>${hostList}
<form method="post" action="${path}">${hidden(p, { action: "add-host" })}${select("role", "Add a host role", options(anyRole.filter((r) => !hosts.includes(r.id)), null, "Choose a role", "@"))}<button class="small">Add role</button></form></section>
${await blacklistSection(p, "giveaways", path)}
<h2>Templates</h2><section class="panel">${templates || "<p>No templates yet.</p>"}<p>Start one in Discord with <code>/gw template</code>. You get a preview before it goes live.</p></section>
<h2>${editing ? `Edit “${escape(editing.name)}”` : "New template"}</h2>
<form method="post" action="${path}">${hidden(p, { action: "save" })}<section class="panel">
${input("name", "Template name", editing?.name ?? "", `maxlength="32" required`)}${input("prize", "Prize", t.prize ?? "", `maxlength="200" required`)}
${input("winners", "Winners (1-20)", t.winners ?? 1, `inputmode="numeric"`)}${input("duration", "Duration (like 2h or 1d12h)", t.duration ? spell(t.duration).replaceAll(" ", "") : "1d", "required")}
${select("channel", "Channel", options(p.channels, t.channel_id, "Where the command is used", "# "))}
${select("required_role", "Role needed to enter", options(anyRole, t.required_role, "None", "@"))}
${select("bypass_role", "Role that skips requirements", options(anyRole, t.bypass_role, "None", "@"))}
${select("winner_role", "Role given to winners", options(roles, t.winner_role, "None", "@"))}
${input("daily", "Messages needed today (0 = none)", t.daily ?? 0, `inputmode="numeric"`)}
${check("server_tag", "Must wear the server tag", !!t.server_tag)}${check("dm_winner", "DM the winners", !!t.dm_winner)}${check("dm_host", "DM the host when it ends", !!t.dm_host)}
</section><p class="actions end"><button>${editing ? "Save template" : "Create template"}</button></p></form>`);
}

// --- roles: auto-role and role menus

export async function roles(p: Panel): Promise<Response> {
  if (!can(p, PERM.MANAGE_ROLES)) return forbidden(p, "Manage Roles");
  const path = `${p.home}/roles`;
  const allowed = await assignable(p);
  const chosen = (await p.env.DB.prepare("SELECT role_id FROM autoroles WHERE guild_id = ?").bind(p.guild).all<{ role_id: string }>()).results.map((r) => r.role_id);
  const embeds = (await p.env.DB.prepare("SELECT name, data FROM embeds WHERE guild_id = ? ORDER BY name").bind(p.guild).all<{ name: string; data: string }>()).results;

  if (p.form) {
    const action = text(p.form, "action");
    const id = text(p.form, "role");
    if (action === "sticky") {
      await gateway(p.env).setStickyRoles(p.guild, p.form.has("sticky"));
    } else if (action === "add-auto") {
      if (!allowed.some((r) => r.id === id)) return problem(p, path, "That role can't be given out.");
      if (chosen.length >= 5 && !chosen.includes(id)) return problem(p, path, "You can give up to 5 roles on join.");
      await p.env.DB.prepare("INSERT OR IGNORE INTO autoroles (guild_id, role_id) VALUES (?, ?)").bind(p.guild, id).run();
    } else if (action === "remove-auto") {
      await p.env.DB.prepare("DELETE FROM autoroles WHERE guild_id = ? AND role_id = ?").bind(p.guild, id).run();
    } else if (action === "new-menu") {
      const name = text(p.form, "name").toLowerCase();
      if (!/^[a-z0-9_-]{1,32}$/.test(name)) return problem(p, path, "Use up to 32 letters, numbers, - or _ for the name, without spaces.");
      if (embeds.length >= 50) return problem(p, path, "A server can have 50 embeds. Delete one first.");
      if (!embeds.some((e) => e.name === name)) await saveEmbed(p.env, p.guild, name, { title: "Pick your roles", description: "Choose from the menu below.", menu: { roles: [] } });
      return done(`${path}/${name}`);
    }
    return done(path);
  }

  const autoList = chosen.map((id) => item(`@${escape(p.roles.find((r) => r.id === id)?.name ?? "deleted role")}`, "Given to new members",
    remove(p, path, { action: "remove-auto", role: id }))).join("");
  const menus = embeds.map((e) => {
    const d = JSON.parse(e.data) as Custom;
    const n = d.menu?.roles.length ?? 0;
    return item(escape(e.name), n ? `${n} role${n === 1 ? "" : "s"} in the menu` : "No role menu yet", `<a class="button small" href="${path}/${e.name}">Configure</a>`);
  }).join("");
  const sticky = await gateway(p.env).stickyRoles(p.guild);
  const joins = (await gateway(p.env).seesJoins()) ? "" : "<p><b>I can't see members joining</b>, so this can't work yet. The bot's owner has to switch on the Server Members intent.</p>";
  const stickySection = `<h2>Sticky roles</h2><form method="post" action="${path}">${hidden(p, { action: "sticky" })}<section class="panel">
<p>Members who leave and rejoin get their old roles back. Roles with moderation or admin permissions are never given back.</p>${joins}
${check("sticky", "Sticky roles are on", sticky)}</section><p class="save"><button>Save changes</button></p></form>`;
  return show(p, "Role management", `${stickySection}
<section class="panel"><h2>Auto-role on join</h2><p>New members (not bots) get these roles.</p>${autoList}
<form method="post" action="${path}">${hidden(p, { action: "add-auto" })}${select("role", "Add a role", options(allowed.filter((r) => !chosen.includes(r.id)), null, "Choose a role", "@"))}<button class="small">Add role</button></form></section>
<h2>Reaction role embeds</h2><section class="panel">${menus || "<p>No embeds yet.</p>"}</section>
<h2>New role embed</h2><section class="panel"><form method="post" action="${path}">${hidden(p, { action: "new-menu" })}${input("name", "A short name, without spaces", "", `maxlength="32" required`)}<p><button class="small">Create</button></p></form></section>`);
}

export async function roleMenu(p: Panel, name: string): Promise<Response> {
  if (!can(p, PERM.MANAGE_ROLES)) return forbidden(p, "Manage Roles");
  const path = `${p.home}/roles/${name}`;
  const data = await load(p.env, p.guild, name);
  if (!data) return show(p, "Not found", `<p>That embed no longer exists. <a href="${p.home}/roles">Back to role management</a></p>`, 404);
  const menu: Menu = data.menu ?? { roles: [] };
  const allowed = await assignable(p);

  if (p.form && text(p.form, "action") === "send") {
    const channel = p.channels.find((c) => c.id === text(p.form!, "channel"))?.id;
    if (!channel) return problem(p, path, "Choose a channel.");
    const mine = await channelPermissions(p.env, p.guild, channel, p.user.id, p.user.roles);
    const needed = (1n << 10n) | (1n << 11n);
    if (mine === null || (mine & needed) !== needed) return problem(p, path, "You can't send messages in that channel.");
    const user = { id: p.user.id, username: p.user.username, avatar: null };
    const made = await compose(p.env, p.guild, `{embed:${name}}`, filler(user, await serverInfo(p.env, p.guild)));
    if (!made.embeds.length) return problem(p, path, "That embed is empty. Give it a title or description first.");
    try {
      const sent = await api<{ id: string }>(p.env, "POST", `/channels/${channel}/messages`, { embeds: made.embeds, components: made.components, allowed_mentions: { parse: [] } });
      await p.env.DB.prepare("INSERT OR REPLACE INTO embed_posts (guild_id, channel_id, message_id, names, template, user) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(p.guild, channel, sent.id, ` ${name} `, `{embed:${name}}`, JSON.stringify(user)).run();
    } catch (err) {
      console.error(err);
      return problem(p, path, "I couldn't post there. Check that I can view the channel and send embeds in it.");
    }
    return done(path);
  }

  if (p.form) {
    const picked = p.form.getAll("role").filter((v): v is string => typeof v === "string");
    // Roles already in the menu may stay, even if this person couldn't add them.
    const kept = new Set(menu.roles.map((r) => r.id));
    const ids = picked.filter((id) => kept.has(id) || allowed.some((r) => r.id === id)).slice(0, 25);
    const i = { type: 3, token: "", guild_id: p.guild, member: { user: { id: p.user.id }, roles: p.user.roles, permissions: "0" } };
    const { roles: list, refused } = await choose({ ...p.env, OWNER_ID: undefined }, i, menu, ids);
    for (const entry of list) {
      if (!p.form.has(`label_${entry.id}`)) continue; // just added: it keeps the role's name
      entry.label = text(p.form, `label_${entry.id}`).slice(0, 100) || entry.label;
      entry.description = text(p.form, `about_${entry.id}`).slice(0, 100) || undefined;
      const emoji = text(p.form, `emoji_${entry.id}`);
      if (emoji && !emojiOf(emoji)) return problem(p, path, `The emoji for ${escape(entry.label)} didn't work. Paste the emoji itself, or &lt;:name:id&gt; for a server one.`);
      entry.emoji = emoji || undefined;
    }
    const color = text(p.form, "color");
    const hex = color.match(/^#?([0-9a-f]{6})$/i)?.[1];
    if (color && !hex) return problem(p, path, "The colour has to look like #ff0000.");
    data.title = text(p.form, "title").slice(0, 256) || undefined;
    data.description = text(p.form, "description").slice(0, 4000) || undefined;
    data.color = hex ? parseInt(hex, 16) : undefined;
    data.menu = { roles: list, placeholder: text(p.form, "placeholder").slice(0, 150) || undefined, one: text(p.form, "mode") === "one" };
    await saveEmbed(p.env, p.guild, name, data);
    await refreshPosts(p.env, p.guild, name);
    if (refused.length) return problem(p, path, "Saved, but some roles were left out because they are above you or me.");
    return done(path);
  }

  const inMenu = new Set(menu.roles.map((r) => r.id));
  const offered = [...p.roles.filter((r) => inMenu.has(r.id)), ...allowed.filter((r) => !inMenu.has(r.id))];
  const details = menu.roles.map((r) => `<section class="panel"><h2>@${escape(p.roles.find((x) => x.id === r.id)?.name ?? r.label)}</h2>
${input(`label_${r.id}`, "Name in the menu", r.label, `maxlength="100"`)}${input(`about_${r.id}`, "Description", r.description ?? "", `maxlength="100"`)}${input(`emoji_${r.id}`, "Emoji", r.emoji ?? "", `maxlength="60"`)}</section>`).join("");
  return show(p, `Embed ${name}`, `
<form method="post" action="${path}">${hidden(p, { action: "save" })}
<section class="panel"><h2>Embed</h2>${input("title", "Title", data.title ?? "", `maxlength="256"`)}
<label>Description<textarea name="description" rows="5" maxlength="4000">\n${escape(data.description ?? "")}</textarea></label>
${input("color", "Colour", data.color === undefined ? "" : `#${data.color.toString(16).padStart(6, "0")}`, `maxlength="7" placeholder="#ff0000"`)}</section>
<h2>Menu</h2><section class="panel">${input("placeholder", "Text on the closed menu", menu.placeholder ?? "", `maxlength="150" placeholder="Make a selection"`)}
${select("mode", "How many can someone have?", `<option value="many"${menu.one ? "" : " selected"}>Any number</option><option value="one"${menu.one ? " selected" : ""}>Only one</option>`)}
<label>Roles in the menu</label><div class="checks">${offered.map((r) => check("role", `@${escape(r.name)}`, inMenu.has(r.id), r.id)).join("") || "<p>No roles can be added.</p>"}</div></section>
<div class="grid">${details}</div>
<p class="save"><button>Save changes</button></p></form>
<h2>Post it</h2><section class="panel"><form method="post" action="${path}">${hidden(p, { action: "send" })}${select("channel", "Channel", options(p.channels, null, "Choose a channel", "# "))}<p><button class="small">Send embed</button></p></form><p>Save first. Messages already sent update when you save.</p></section>`);
}

// --- autoresponder

const MODES: [Responder["mode"], string][] = [["contains", "As a whole word, anywhere"], ["inside", "Even inside other words"], ["exact", "The whole message"], ["starts", "Start of the message"]];

export async function autoresponder(p: Panel): Promise<Response> {
  const path = `${p.home}/autoresponder`;
  const list = (await p.env.DB.prepare("SELECT * FROM responders WHERE guild_id = ? ORDER BY trigger").bind(p.guild).all<Responder>()).results;
  if (p.form) {
    const trigger = text(p.form, "trigger").toLowerCase().slice(0, 100);
    if (text(p.form, "action") === "delete") {
      await p.env.DB.prepare("DELETE FROM responders WHERE guild_id = ? AND trigger = ?").bind(p.guild, trigger).run();
    } else {
      const response = text(p.form, "response").slice(0, 1500);
      const mode = MODES.find(([value]) => value === text(p.form!, "mode"))?.[0] ?? "contains";
      if (!trigger || !response) return problem(p, path, "Give me both a trigger and a response.");
      if (list.length >= 50 && !list.some((r) => r.trigger === trigger)) return problem(p, path, "A server can have 50 autoresponders.");
      await p.env.DB.prepare("INSERT OR REPLACE INTO responders (guild_id, trigger, response, mode) VALUES (?, ?, ?, ?)").bind(p.guild, trigger, response, mode).run();
    }
    await gateway(p.env).watchChanged();
    return done(path);
  }
  const editing = list.find((r) => r.trigger === p.url.searchParams.get("edit"));
  const rows = list.map((r) => item(escape(r.trigger), escape(r.response.slice(0, 120)),
    `<a class="button quiet small" href="${path}?edit=${encodeURIComponent(r.trigger)}">Edit</a>${remove(p, path, { action: "delete", trigger: r.trigger })}`)).join("");
  return show(p, "Autoresponder", `<section class="panel">${rows || "<p>No autoresponders yet.</p>"}</section>
<h2>${editing ? "Edit reply" : "New reply"}</h2><form method="post" action="${path}">${hidden(p, { action: "save" })}<section class="panel">
${input("trigger", "When someone says", editing?.trigger ?? "", `maxlength="100" required`)}
<label>I answer<textarea name="response" rows="4" maxlength="1500" required>\n${escape(editing?.response ?? "")}</textarea></label>
${select("mode", "Match", MODES.map(([value, label]) => `<option value="${value}"${editing?.mode === value ? " selected" : ""}>${label}</option>`).join(""))}
<p>Variables like <code>{user}</code> and <code>{embed:name}</code> work.</p></section><p class="actions end"><button>${editing ? "Save reply" : "Add reply"}</button></p></form>`);
}

// --- honeypot

const TRAP_OPTIONS: [string, string][] = [["warning", "Post a warning in the channel"], ["dm", "DM the member"], ["reinvite", "Invite them back (softban)"], ["forward", "Forward their message to the log"], ["timeout", "Also time them out for an hour"], ["recent", "Delete only the last 15 minutes"], ["warmer", "Keep the channel active daily"], ["name", "Rename the channel daily"], ["chaos", "Rename to random characters daily"]];

export async function honeypot(p: Panel): Promise<Response> {
  if (!can(p, PERM.BAN)) return forbidden(p, "Ban Members");
  const path = `${p.home}/honeypot`;
  const traps = (await p.env.DB.prepare("SELECT * FROM honeypots WHERE guild_id = ?").bind(p.guild).all<Trap>()).results;
  const named = (id: string | null) => p.channels.find((c) => c.id === id);
  if (p.form) {
    const removing = text(p.form, "action") === "delete";
    const channel = text(p.form, "channel");
    // A honeypot whose channel was deleted can still be removed.
    if (!named(channel) && !(removing && traps.some((t) => t.channel_id === channel))) return problem(p, path, "Choose a channel.");
    const log = named(text(p.form, "log"))?.id;
    const picked = TRAP_OPTIONS.map(([value]) => value).filter((value) => p.form!.getAll("options").includes(value));
    const result = await setTrap(p.env, p.guild, {
      channel: [channel], log: log ? [log] : [], action: removing ? "disabled" : text(p.form, "trap_action"), options: [...picked, "many"],
    });
    if (result.kind === "fail") return problem(p, path, escape(result.text.replace(/<#(\d+)>/g, (_, id) => `#${named(id)?.name ?? "channel"}`).replaceAll("**", "")));
    return done(path);
  }
  const editing = traps.find((t) => t.channel_id === p.url.searchParams.get("edit"));
  const on = new Set<string>(editing ? JSON.parse(editing.options) : ["warning", "dm", "reinvite"]);
  const rows = traps.map((t) => item(`# ${escape(named(t.channel_id)?.name ?? "deleted channel")}`, `${t.action === "ban" ? "Bans" : "Softbans"} · caught ${t.caught}`,
    `<a class="button quiet small" href="${path}?edit=${t.channel_id}">Edit</a>${remove(p, path, { action: "delete", channel: t.channel_id })}`)).join("");
  return show(p, "Honeypot", `<section class="panel">${rows || "<p>No honeypots yet.</p>"}<p>Anyone who types in a honeypot is banned or softbanned, moderators too.</p></section>
<h2>${editing ? "Edit honeypot" : "New honeypot"}</h2><form method="post" action="${path}">${hidden(p, { action: "save" })}<section class="panel">
${select("channel", "Honeypot channel", options(p.channels, editing?.channel_id, "Choose a channel", "# "))}
${select("log", "Log channel", options(p.channels, editing?.log_channel_id, "None", "# "))}
${select("trap_action", "Action", `<option value="softban"${editing?.action === "ban" ? "" : " selected"}>Softban (kick)</option><option value="ban"${editing?.action === "ban" ? " selected" : ""}>Ban</option>`)}
<div class="checks">${TRAP_OPTIONS.map(([value, label]) => check("options", label, on.has(value), value)).join("")}</div>
</section><p class="actions end"><button>${editing ? "Save honeypot" : "Create honeypot"}</button></p></form>`);
}

// --- appearance

const MAX_IMAGE = 2 * 1024 * 1024;
const KINDS: [string, number[]][] = [["image/png", [0x89, 0x50, 0x4e, 0x47]], ["image/jpeg", [0xff, 0xd8, 0xff]], ["image/gif", [0x47, 0x49, 0x46, 0x38]]];

/** The upload as Discord wants it, null if nothing was chosen, or a message saying what's wrong. */
async function picture(form: FormData, key: string): Promise<{ data: string } | string | null> {
  const file = form.get(key) as File | string | null;
  if (!file || typeof file === "string" || !file.size) return null;
  if (file.size > MAX_IMAGE) return "Images can be up to 2 MB.";
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = KINDS.find(([, magic]) => magic.every((b, i) => bytes[i] === b))?.[0];
  if (!type) return "Use a PNG, JPG or GIF image.";
  let raw = "";
  for (let at = 0; at < bytes.length; at += 0x8000) raw += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return { data: `data:${type};base64,${btoa(raw)}` };
}

export async function appearance(p: Panel): Promise<Response> {
  const path = `${p.home}/look`;
  const me = await api<{ nick?: string | null; avatar?: string | null; banner?: string | null }>(p.env, "GET", `/guilds/${p.guild}/members/${p.env.DISCORD_APPLICATION_ID}`);
  const style = await p.env.DB.prepare("SELECT color FROM guild_style WHERE guild_id = ?").bind(p.guild).first<{ color: number }>();

  if (p.form) {
    const typed = text(p.form, "color");
    const color = typed.match(/^#?([0-9a-f]{6})$/i)?.[1];
    if (typed && !color) return problem(p, path, "The colour has to look like #ff0000.");
    const change: Record<string, string | null> = {};
    const nick = text(p.form, "nick").slice(0, 32);
    if (nick !== (me.nick ?? "")) change.nick = nick || null;
    for (const key of ["avatar", "banner"]) {
      if (p.form.has(`reset_${key}`)) change[key] = null;
      const image = await picture(p.form, key);
      if (typeof image === "string") return problem(p, path, image);
      if (image) change[key] = image.data;
    }
    if (Object.keys(change).length) {
      try {
        await api(p.env, "PATCH", `/guilds/${p.guild}/members/@me`, change, "Changed in the dashboard");
      } catch (err) {
        console.error(err);
        return problem(p, path, String(err).includes("too fast") || String(err).includes(": 429 ")
          ? "Discord says the profile is being changed too often. Try again later."
          : "Discord refused that change. Check my Change Nickname permission, or try another image.");
      }
    }
    if (color) await p.env.DB.prepare("INSERT OR REPLACE INTO guild_style (guild_id, color) VALUES (?, ?)").bind(p.guild, parseInt(color, 16)).run();
    else await p.env.DB.prepare("DELETE FROM guild_style WHERE guild_id = ?").bind(p.guild).run();
    return done(path);
  }

  const app = p.env.DISCORD_APPLICATION_ID;
  const current = (kind: "avatar" | "banner", hash: string | null | undefined) =>
    hash?.match(/^\w+$/) ? `<img class="${kind}" src="https://cdn.discordapp.com/guilds/${p.guild}/users/${app}/${kind}s/${hash}.png?size=512" alt="Current ${kind}">` : "";
  return show(p, "Appearance", `<form method="post" action="${path}" enctype="multipart/form-data">${hidden(p)}
<section class="panel"><h2>Bot profile</h2><p>These change how the bot looks in this server only.</p>
${input("nick", "Nickname", me.nick ?? "", `maxlength="32" placeholder="The bot's usual name"`)}
<label>Avatar (PNG, JPG or GIF, up to 2 MB)${current("avatar", me.avatar)}<input type="file" name="avatar" accept="image/png,image/jpeg,image/gif"></label>${me.avatar ? check("reset_avatar", "Go back to the usual avatar", false) : ""}
<label>Banner (PNG, JPG or GIF, up to 2 MB)${current("banner", me.banner)}<input type="file" name="banner" accept="image/png,image/jpeg,image/gif"></label>${me.banner ? check("reset_banner", "Remove the banner", false) : ""}</section>
<h2>Messages</h2><section class="panel">${input("color", "Colour of the bot's responses", style ? `#${style.color.toString(16).padStart(6, "0")}` : "", `maxlength="7" placeholder="#3fbfbb"`)}</section>
<p class="save"><button>Save changes</button></p></form>`);
}
