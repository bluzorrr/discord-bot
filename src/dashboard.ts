/**
 * The web dashboard at bluzor.dev/bot/dashboard. The website forwards /bot/* here.
 * People sign in with Discord and change the settings of servers they can manage.
 */
import { type Env, api, PERM } from "./discord.ts";
import { page, escape, TOS_URL, POLICY_URL } from "./theme.ts";
import { gateway } from "./leveling.ts";
import { offModules, switchModule, SWITCHABLE } from "./modules.ts";
import * as panels from "./panels.ts";
import { appealConfig, appealLink, saveAppealConfig } from "./appeals.ts";

const BASE = "/bot/dashboard";
const DAY = 86400;
const now = () => Math.floor(Date.now() / 1000);
const random = () => [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha = async (s: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
const cookie = (req: Request, name: string) => req.headers.get("cookie")?.match(new RegExp(`(?:^|;\\s*)${name}=([0-9a-f]+)`))?.[1];
const setCookie = (name: string, value: string, age: number) => `${name}=${value}; Path=/bot; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`;
const canManage = (permissions: bigint) => (permissions & (PERM.MANAGE_GUILD | (1n << 3n))) !== 0n;

export interface Session { id: string; user_id: string; username: string; guilds: string; csrf: string }
interface Guild { id: string; name: string; icon?: string | null; owner_id: string; roles: panels.Role[] }
interface Access { info: Guild; roles: string[]; permissions: bigint }

function go(location: string, cookies: string[] = [], status = 302): Response {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(null, { status, headers });
}

const signInPage = (note = "", status = 200) => page("Bot Dashboard",
  `${note && `<p><b>${note}</b></p>`}<p>Sign in with Discord to change the bot's settings in servers you manage.</p><p><a class="button" href="${BASE}/login">Sign in with Discord →</a></p>
<div class="grid"><div class="panel"><h2>Leveling</h2><p>Turn XP on and choose where level-ups go.</p></div><div class="panel"><h2>Moderation</h2><p>Set your log channel and how long warnings last.</p></div><div class="panel"><h2>Messages</h2><p>Write welcome and boost messages and pick a colour.</p></div></div>
<p><a href="${POLICY_URL}">Privacy policy</a> · <a href="${TOS_URL}">Terms of service</a></p>`, status);

export async function dashboard(env: Env, req: Request, url: URL): Promise<Response> {
  const home = env.DASHBOARD_URL!;
  const path = url.pathname.slice(BASE.length).replace(/\/$/, "");
  // The sign-in cookie only works on the public address, so send direct visitors there.
  if (!req.headers.get("x-dashboard-proxy")) return go(home);
  if (!env.DISCORD_CLIENT_SECRET) return page("Dashboard", "<p>The dashboard isn't set up yet.</p>", 503);

  if (path === "/login") {
    const state = random();
    const query = new URLSearchParams({ client_id: env.DISCORD_APPLICATION_ID, response_type: "code", redirect_uri: `${home}/callback`, scope: "identify guilds", state });
    // Someone appealing a ban goes back to that form after signing in.
    const next = url.searchParams.get("next")?.match(/^\d{17,20}$/)?.[0] ?? "";
    return go(`https://discord.com/oauth2/authorize?${query}`, [setCookie("bd_state", state, 600), setCookie("bd_next", next, next ? 600 : 0)]);
  }
  if (path === "/callback") return callback(env, req, url);

  const session = await sessionFor(env, req);
  if (!session) return signInPage();

  const form = req.method === "POST" ? await req.formData().catch(() => new FormData()) : null;
  // Proves the form came from our own page, not from another site.
  if (form && form.get("csrf") !== session.csrf) return page("Dashboard", `<p>That form expired. <a href="${BASE}">Go back</a> and try again.</p>`, 403);

  if (path === "/logout" && form) {
    await env.DB.prepare("DELETE FROM web_sessions WHERE id = ?").bind(session.id).run();
    return go(BASE, [setCookie("bd_session", "", 0)], 303);
  }
  const at = path.match(/^\/server\/(\d{17,20})(?:\/([a-z]+))?(?:\/([a-z0-9_-]{1,32}))?$/);
  if (at) return server(env, session, at[1], at[2] ?? "", at[3] ?? "", form, url);
  if (path === "") return servers(env, session);
  return page("Not found", `<p><a href="${BASE}">Back to the dashboard</a></p>`, 404);
}

export async function sessionFor(env: Env, req: Request): Promise<Session | null> {
  const token = cookie(req, "bd_session");
  return token ? env.DB.prepare("SELECT * FROM web_sessions WHERE id = ? AND expires > ?").bind(await sha(token), now()).first<Session>() : null;
}

async function callback(env: Env, req: Request, url: URL): Promise<Response> {
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state || state !== cookie(req, "bd_state")) return signInPage("The sign-in was cancelled or expired. Try again.", 400);

  const answer = await fetch("https://discord.com/api/v10/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env.DISCORD_APPLICATION_ID, client_secret: env.DISCORD_CLIENT_SECRET!.trim(), grant_type: "authorization_code", code, redirect_uri: `${env.DASHBOARD_URL}/callback` }),
  });
  const access = answer.ok ? ((await answer.json()) as { access_token?: string }).access_token : undefined;
  const ask = async <T>(path: string) => {
    const res = await fetch(`https://discord.com/api/v10${path}`, { headers: { authorization: `Bearer ${access}` } });
    return res.ok ? ((await res.json()) as T) : null;
  };
  const me = access ? await ask<{ id: string; username: string }>("/users/@me") : null;
  const list = me ? await ask<{ id: string; name: string; icon?: string | null; owner: boolean; permissions: string }[]>("/users/@me/guilds") : null;
  if (!me || !list) {
    console.error(`Discord sign-in failed: token ${answer.status}`);
    return signInPage("Discord didn't complete the sign-in. Try again.", 502);
  }
  // The access token is used for those two reads only and is never stored.
  const guilds = list.filter((g) => g.owner || canManage(BigInt(g.permissions))).map((g) => ({ id: g.id, name: g.name, icon: g.icon }));
  const token = random();
  await env.DB.prepare("DELETE FROM web_sessions WHERE expires < ?").bind(now()).run();
  await env.DB.prepare("INSERT INTO web_sessions (id, user_id, username, guilds, csrf, expires) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(await sha(token), me.id, me.username, JSON.stringify(guilds), random(), now() + DAY).run();
  const next = cookie(req, "bd_next");
  return go(next ? appealLink(env, next) : env.DASHBOARD_URL!, [setCookie("bd_session", token, DAY), setCookie("bd_state", "", 0), setCookie("bd_next", "", 0)]);
}

function serverIcon(g: { id: string; name: string; icon?: string | null }): string {
  return g.icon?.match(/^\w+$/)
    ? `<img src="https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=128" alt="">`
    : `<i>${escape([...g.name][0] ?? "?")}</i>`;
}

const signOut = (session: Session) =>
  `<form method="post" action="${BASE}/logout"><input type="hidden" name="csrf" value="${session.csrf}"><button class="quiet">Sign out</button></form>`;

async function servers(env: Env, session: Session): Promise<Response> {
  const mine = JSON.parse(session.guilds) as { id: string; name: string; icon?: string | null }[];
  // The bot's own list, so names and icons are current even for an older sign-in.
  const joined = new Map((await api<{ id: string; name: string; icon: string | null }[]>(env, "GET", "/users/@me/guilds?limit=200")).map((g) => [g.id, g]));
  const here = mine.flatMap((g) => joined.get(g.id) ?? []);
  const card = (g: (typeof here)[number]) =>
    `<a class="card" href="${BASE}/server/${g.id}">${serverIcon(g)}<span>${escape(g.name)}</span><em>Manage →</em></a>`;
  return page("Your servers",
    `<p>Signed in as <b>${escape(session.username)}</b>. Pick a server to set up.</p>${here.length
      ? `<div class="grid">${here.map(card).join("")}</div>`
      : `<div class="grid"><div class="panel"><p>The bot isn't in any server where you have <b>Manage Server</b>.</p></div></div>`}${signOut(session)}`, 200, "Dashboard");
}

/** Checked with Discord on every visit, so losing a role takes effect at once. */
async function allowed(env: Env, guild: string, user: string): Promise<Access | null> {
  try {
    const [info, member] = await Promise.all([
      api<Guild>(env, "GET", `/guilds/${guild}`),
      api<{ roles: string[] }>(env, "GET", `/guilds/${guild}/members/${user}`),
    ]);
    const permissions = info.roles.filter((r) => r.id === guild || member.roles.includes(r.id)).reduce((all, r) => all | BigInt(r.permissions), 0n);
    return info.owner_id === user || canManage(permissions) ? { info, roles: member.roles, permissions } : null;
  } catch (err) {
    console.error(err);
    return null;
  }
}

type Greet = { kind: string; channel_id: string | null; message: string | null };
type Channel = panels.Channel;

const PAGES: Record<string, string> = { leveling: "Leveling", moderation: "Moderation", welcome: "Welcome messages", boost: "Boost messages" };
/** Pages that manage lists of things have their own code. */
const PANELS: Record<string, (p: panels.Panel) => Promise<Response>> = {
  giveaways: panels.giveaways, roles: panels.roles, autoresponder: panels.autoresponder, honeypot: panels.honeypot, look: panels.appearance, applications: panels.applications, logging: panels.logging, antiraid: panels.antiraid, sticky: panels.stickyMessages, appeals: panels.appeals,
};
const GREETINGS: Record<string, string> = { welcome: "greet", boost: "boost" };
/** Cards whose switch turns a group of commands on or off. */
const COMMAND_CARDS: Record<string, string> = { moderation: "Moderation", roles: "Roles", giveaways: "Giveaways", honeypot: "Honeypot", autoresponder: "Autoresponder" };
const DISCORD_ONLY = [["Verification", "/verifysetup"], ["Embeds", "/embed create"], ["Starboard", "/starboard setup"]];

const greetingRow = (env: Env, guild: string, kind: string) =>
  env.DB.prepare("SELECT kind, channel_id, message FROM greetings WHERE guild_id = ? AND kind = ?").bind(guild, kind).first<Greet>();

async function server(env: Env, session: Session, guild: string, section: string, item: string, form: FormData | null, url: URL): Promise<Response> {
  const access = await allowed(env, guild, session.user_id);
  if (!access) return page("No access", `<p>You need <b>Manage Server</b> there, and the bot has to be in the server.</p><p><a href="${BASE}">Back</a></p>`, 403);
  const { info } = access;
  const home = `${BASE}/server/${guild}`;
  const owner = info.owner_id === session.user_id;
  const may = (permission: bigint) => owner || (access.permissions & (permission | (1n << 3n))) !== 0n;
  if (form && section === "toggle") {
    if (panels.text(form, "module") === "honeypot" && !may(PERM.BAN)) return page("No access", `<p>You need <b>Ban Members</b> to switch the honeypot.</p><p><a href="${home}">Back</a></p>`, 403);
    return toggle(env, guild, home, form);
  }
  if (!section) return modules(env, session, guild, info);
  if (!PAGES[section] && !PANELS[section]) return page("Not found", `<p><a href="${home}">Back</a></p>`, 404);

  const channels = (await api<Channel[]>(env, "GET", `/guilds/${guild}/channels`))
    .filter((c) => c.type === 0 || c.type === 5).sort((a, b) => a.position - b.position);
  const panel: panels.Panel = {
    env, guild, name: info.name, roles: info.roles, channels, csrf: session.csrf, home, url, form,
    user: { id: session.user_id, username: session.username, roles: access.roles, permissions: access.permissions, owner },
  };
  if (PANELS[section]) {
    if (item) return section === "roles" ? panels.roleMenu(panel, item) : page("Not found", `<p><a href="${home}">Back</a></p>`, 404);
    return PANELS[section](panel);
  }
  if (section === "leveling") {
    const handled = (await panels.boostAction(panel)) ?? (await panels.blacklistAction(panel, "leveling", `${home}/leveling`));
    if (handled) return handled;
  }
  if (form) {
    await save(env, guild, section, form, channels);
    return go(`${home}/${section}?saved=1`, [], 303);
  }

  const pick = (name: string, label: string, chosen: string | null | undefined, none: string) =>
    `<label>${label}<select name="${name}"><option value="">${none}</option>${channels.map((c) => `<option value="${c.id}"${c.id === chosen ? " selected" : ""}># ${escape(c.name)}</option>`).join("")}</select></label>`;
  let fields: string;
  if (section === "leveling") {
    const level = await gateway(env).levelSettings(guild);
    fields = `<label class="check"><input type="checkbox" name="leveling"${level.enabled ? " checked" : ""}> Members earn XP</label>${pick("channel", "Level-up messages", level.channel_id, "Where the member is chatting")}`;
  } else if (section === "moderation") {
    const mod = await env.DB.prepare("SELECT log_channel_id, warn_days FROM mod_config WHERE guild_id = ?").bind(guild).first<{ log_channel_id: string | null; warn_days: number | null }>();
    fields = `${pick("channel", "Moderation log", mod?.log_channel_id, "Off")}<label>Warnings last (days, 0 = forever)<input type="number" name="warn_days" min="0" max="365" value="${mod?.warn_days ?? 30}"></label>`;
  } else {
    const g = await greetingRow(env, guild, GREETINGS[section]);
    fields = `${pick("channel", "Channel", g?.channel_id, "Off")}<label>Message<textarea name="message" rows="5" maxlength="2000" placeholder="Leave empty for the usual message">\n${escape(g?.message ?? "")}</textarea></label>
<p>You can use <code>{user}</code> <code>{server_name}</code> <code>{server_membercount}</code> <code>{embed:name}</code>. <b>/variables</b> lists them all.</p>`;
  }
  return page(PAGES[section],
    `<p><a href="${home}">← ${escape(info.name)} modules</a></p>${url.searchParams.has("saved") ? `<p class="saved">Saved.</p>` : ""}
<form method="post" action="${home}/${section}"><input type="hidden" name="csrf" value="${session.csrf}"><section class="panel">${fields}</section>
<p class="save"><button>Save changes</button></p></form>${section === "leveling" ? await panels.boostSection(panel) + await panels.blacklistSection(panel, "leveling", `${home}/leveling`) : ""}`, 200, info.name);
}

/** The first thing shown for a server: every module, with its switch. */
async function modules(env: Env, session: Session, guild: string, info: Guild): Promise<Response> {
  const home = `${BASE}/server/${guild}`;
  const [level, off, greet, boost, raid, appeal] = await Promise.all([
    gateway(env).levelSettings(guild), offModules(env, guild), greetingRow(env, guild, "greet"), greetingRow(env, guild, "boost"), gateway(env).raidConfig(guild), appealConfig(env, guild),
  ]);
  const card = (key: string, title: string, about: string, on: boolean | null, manage: boolean) => {
    const power = on === null ? "" : `<form method="post" action="${home}/toggle"><input type="hidden" name="csrf" value="${session.csrf}"><input type="hidden" name="module" value="${key}"><input type="hidden" name="state" value="${on ? "off" : "on"}"><button class="switch" role="switch" aria-checked="${on}" aria-label="Turn ${title} ${on ? "off" : "on"}"></button></form>`;
    return `<section class="panel module"><div><h2>${title}</h2>${power}</div><p>${about}</p>${manage ? `<a class="button small" href="${home}/${key}">Manage</a>` : ""}</section>`;
  };
  return page(info.name,
    `<p class="where">${serverIcon({ id: guild, name: info.name, icon: info.icon })}<a href="${BASE}">← Your servers</a></p>
<div class="grid">
${card("leveling", "Leveling", "XP, ranks and level-up messages.", !!level.enabled, true)}
${card("moderation", "Moderation", "Bans, warnings, jail and the mod log.", !off.has("Moderation"), true)}
${card("antiraid", "Anti-raid", "Spots join floods and stops them.", raid.enabled, true)}
${card("appeals", "Ban appeals", "A web form for banned members, answered by your staff.", appeal.enabled, true)}
${card("sticky", "Sticky messages", "Keeps a message at the bottom of a channel.", null, true)}
${card("logging", "Logging", "Deleted messages, role and channel changes, voice and honeypot logs.", null, true)}
${card("welcome", "Welcome", "Greets members when they join.", !!greet?.channel_id, true)}
${card("boost", "Boost messages", "Thanks members who boost.", !!boost?.channel_id, true)}
${card("roles", "Role management", "Auto-role, sticky roles, reaction role embeds and role commands.", !off.has("Roles"), true)}
${card("giveaways", "Giveaways", "Templates and host roles.", !off.has("Giveaways"), true)}
${card("autoresponder", "Autoresponder", "Automatic replies to words and phrases.", !off.has("Autoresponder"), true)}
${card("honeypot", "Honeypot", "Trap channels that catch spam bots.", !off.has("Honeypot"), true)}
${card("applications", "Applications", "Applications and who is blacklisted from them.", null, true)}
${card("look", "Appearance", "Nickname, avatar, banner and colour.", null, true)}
</div>
<h2>Set up in Discord</h2><div class="grid">${DISCORD_ONLY.map(([title, command]) => `<section class="panel module"><div><h2>${title}</h2></div><p><code>${command}</code></p></section>`).join("")}</div>`, 200, "Modules");
}

async function toggle(env: Env, guild: string, home: string, form: FormData): Promise<Response> {
  const key = panels.text(form, "module");
  const on = panels.text(form, "state") === "on";
  if (key === "leveling") {
    await gateway(env).configure(guild, { enabled: on });
  } else if (COMMAND_CARDS[key] && SWITCHABLE.includes(COMMAND_CARDS[key])) {
    await switchModule(env, guild, COMMAND_CARDS[key], on);
    // The live connection keeps these lists in memory.
    if (key === "honeypot") await gateway(env).trapsChanged();
    if (key === "autoresponder") await gateway(env).watchChanged();
  } else if (key === "antiraid") {
    // Turning it on goes through its page, where permissions are checked.
    if (on) return go(`${home}/antiraid`, [], 303);
    await gateway(env).setRaidConfig(guild, { ...(await gateway(env).raidConfig(guild)), enabled: false });
  } else if (key === "appeals") {
    if (on) return go(`${home}/appeals`, [], 303);
    await saveAppealConfig(env, guild, { ...(await appealConfig(env, guild)), enabled: false });
  } else if (GREETINGS[key]) {
    // These are on when they have a channel, so turning one on means choosing it.
    if (on) return go(`${home}/${key}`, [], 303);
    await env.DB.prepare("UPDATE greetings SET channel_id = NULL WHERE guild_id = ? AND kind = ?").bind(guild, GREETINGS[key]).run();
  }
  return go(home, [], 303);
}

/** Saves one of the simple module pages. */
async function save(env: Env, guild: string, section: string, form: FormData, channels: Channel[]): Promise<void> {
  // Only this server's text channels are accepted.
  const channel = channels.find((c) => c.id === form.get("channel"))?.id ?? null;
  if (section === "leveling") {
    await gateway(env).configure(guild, { enabled: form.get("leveling") === "on", channel });
  } else if (section === "moderation") {
    const days = Math.min(365, Math.max(0, Math.trunc(Number(panels.text(form, "warn_days") || 30)) || 0));
    await env.DB.prepare("INSERT INTO mod_config (guild_id, log_channel_id, warn_days) VALUES (?, ?, ?) ON CONFLICT (guild_id) DO UPDATE SET log_channel_id = excluded.log_channel_id, warn_days = excluded.warn_days")
      .bind(guild, channel, days).run();
  } else {
    await env.DB.prepare("INSERT INTO greetings (guild_id, kind, channel_id, message) VALUES (?, ?, ?, ?) ON CONFLICT (guild_id, kind) DO UPDATE SET channel_id = excluded.channel_id, message = excluded.message")
      .bind(guild, GREETINGS[section], channel, panels.text(form, "message").slice(0, 2000) || null).run();
  }
}
