/**
 * The web dashboard at bluzor.dev/bot/dashboard. The website forwards /bot/* here.
 * People sign in with Discord and change the settings of servers they can manage.
 */
import { type Env, api, PERM } from "./discord.ts";
import { page, escape, LEGAL_URL } from "./theme.ts";
import { gateway } from "./leveling.ts";

const BASE = "/bot/dashboard";
const DAY = 86400;
const now = () => Math.floor(Date.now() / 1000);
const random = () => [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha = async (s: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
const cookie = (req: Request, name: string) => req.headers.get("cookie")?.match(new RegExp(`(?:^|;\\s*)${name}=([0-9a-f]+)`))?.[1];
const setCookie = (name: string, value: string, age: number) => `${name}=${value}; Path=/bot; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`;
const canManage = (permissions: bigint) => (permissions & (PERM.MANAGE_GUILD | (1n << 3n))) !== 0n;

interface Session { id: string; user_id: string; username: string; guilds: string; csrf: string }
interface Guild { id: string; name: string; owner_id: string; roles: { id: string; permissions: string }[] }

function go(location: string, cookies: string[] = [], status = 302): Response {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(null, { status, headers });
}

const signInPage = (note = "", status = 200) => page("Bot Dashboard",
  `${note && `<p><b>${note}</b></p>`}<p>Sign in with Discord to change the bot's settings in servers you manage.</p><p><a class="button" href="${BASE}/login">Sign in with Discord →</a></p>
<div class="grid"><div class="panel"><h2>Leveling</h2><p>Turn XP on and choose where level-ups go.</p></div><div class="panel"><h2>Moderation</h2><p>Set your log channel and how long warnings last.</p></div><div class="panel"><h2>Messages</h2><p>Write welcome and boost messages and pick a colour.</p></div></div>
<p><a href="${LEGAL_URL}/privacy">Privacy policy</a> · <a href="${LEGAL_URL}/terms">Terms of service</a></p>`, status);

export async function dashboard(env: Env, req: Request, url: URL): Promise<Response> {
  const home = env.DASHBOARD_URL!;
  const path = url.pathname.slice(BASE.length).replace(/\/$/, "");
  // The sign-in cookie only works on the public address, so send direct visitors there.
  if (!req.headers.get("x-dashboard-proxy")) return go(home);
  if (!env.DISCORD_CLIENT_SECRET) return page("Dashboard", "<p>The dashboard isn't set up yet.</p>", 503);

  if (path === "/login") {
    const state = random();
    const query = new URLSearchParams({ client_id: env.DISCORD_APPLICATION_ID, response_type: "code", redirect_uri: `${home}/callback`, scope: "identify guilds", state });
    return go(`https://discord.com/oauth2/authorize?${query}`, [setCookie("bd_state", state, 600)]);
  }
  if (path === "/callback") return callback(env, req, url);

  const token = cookie(req, "bd_session");
  const session = token
    ? await env.DB.prepare("SELECT * FROM web_sessions WHERE id = ? AND expires > ?").bind(await sha(token), now()).first<Session>()
    : null;
  if (!session) return signInPage();

  const form = req.method === "POST" ? new URLSearchParams(await req.text()) : null;
  // Proves the form came from our own page, not from another site.
  if (form && form.get("csrf") !== session.csrf) return page("Dashboard", `<p>That form expired. <a href="${BASE}">Go back</a> and try again.</p>`, 403);

  if (path === "/logout" && form) {
    await env.DB.prepare("DELETE FROM web_sessions WHERE id = ?").bind(session.id).run();
    return go(BASE, [setCookie("bd_session", "", 0)], 303);
  }
  const guild = path.match(/^\/server\/(\d{17,20})$/)?.[1];
  if (guild) return server(env, session, guild, form, url);
  if (path === "") return servers(env, session);
  return page("Not found", `<p><a href="${BASE}">Back to the dashboard</a></p>`, 404);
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
  return go(env.DASHBOARD_URL!, [setCookie("bd_session", token, DAY), setCookie("bd_state", "", 0)]);
}

const signOut = (session: Session) =>
  `<form method="post" action="${BASE}/logout"><input type="hidden" name="csrf" value="${session.csrf}"><button class="quiet">Sign out</button></form>`;

async function servers(env: Env, session: Session): Promise<Response> {
  const mine = JSON.parse(session.guilds) as { id: string; name: string; icon?: string | null }[];
  const joined = new Set((await api<{ id: string }[]>(env, "GET", "/users/@me/guilds?limit=200")).map((g) => g.id));
  const here = mine.filter((g) => joined.has(g.id));
  const card = (g: (typeof here)[number]) => {
    const icon = g.icon?.match(/^\w+$/)
      ? `<img src="https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=128" alt="">`
      : `<i>${escape([...g.name][0] ?? "?")}</i>`;
    return `<a class="card" href="${BASE}/server/${g.id}">${icon}<span>${escape(g.name)}</span><em>Manage →</em></a>`;
  };
  return page("Your servers",
    `<p>Signed in as <b>${escape(session.username)}</b>. Pick a server to set up.</p>${here.length
      ? `<div class="grid">${here.map(card).join("")}</div>`
      : `<div class="grid"><div class="panel"><p>The bot isn't in any server where you have <b>Manage Server</b>.</p></div></div>`}${signOut(session)}`, 200, "Dashboard");
}

/** Checked with Discord on every visit, so losing a role takes effect at once. */
async function allowed(env: Env, guild: string, user: string): Promise<Guild | null> {
  try {
    const [info, member] = await Promise.all([
      api<Guild>(env, "GET", `/guilds/${guild}`),
      api<{ roles: string[] }>(env, "GET", `/guilds/${guild}/members/${user}`),
    ]);
    const permissions = info.roles.filter((r) => r.id === guild || member.roles.includes(r.id)).reduce((all, r) => all | BigInt(r.permissions), 0n);
    return info.owner_id === user || canManage(permissions) ? info : null;
  } catch (err) {
    console.error(err);
    return null;
  }
}

type Greet = { kind: string; channel_id: string | null; message: string | null };

async function server(env: Env, session: Session, guild: string, form: URLSearchParams | null, url: URL): Promise<Response> {
  const info = await allowed(env, guild, session.user_id);
  if (!info) return page("No access", `<p>You need <b>Manage Server</b> there, and the bot has to be in the server.</p><p><a href="${BASE}">Back</a></p>`, 403);
  const channels = (await api<{ id: string; name: string; type: number; position: number }[]>(env, "GET", `/guilds/${guild}/channels`))
    .filter((c) => c.type === 0 || c.type === 5).sort((a, b) => a.position - b.position);
  const bot = gateway(env);

  if (form) {
    // Only this server's text channels are accepted.
    const channel = (name: string) => channels.find((c) => c.id === form.get(name))?.id ?? null;
    const message = (name: string) => (form.get(name) ?? "").replace(/\r\n/g, "\n").trim().slice(0, 2000) || null;
    const days = Math.min(365, Math.max(0, Math.trunc(Number(form.get("warn_days") || 30)) || 0));
    const color = form.get("color")?.trim().match(/^#?([0-9a-f]{6})$/i)?.[1];
    if (form.get("color")?.trim() && !color) return page("Check the colour", `<p>The colour has to look like <b>#ff0000</b>. Nothing was saved.</p><p><a href="${BASE}/server/${guild}">Back</a></p>`, 400);
    await bot.configure(guild, { enabled: form.get("leveling") === "on", channel: channel("level_channel") });
    await env.DB.prepare("INSERT INTO mod_config (guild_id, log_channel_id, warn_days) VALUES (?, ?, ?) ON CONFLICT (guild_id) DO UPDATE SET log_channel_id = excluded.log_channel_id, warn_days = excluded.warn_days")
      .bind(guild, channel("log_channel"), days).run();
    for (const kind of ["greet", "boost"]) {
      await env.DB.prepare("INSERT INTO greetings (guild_id, kind, channel_id, message) VALUES (?, ?, ?, ?) ON CONFLICT (guild_id, kind) DO UPDATE SET channel_id = excluded.channel_id, message = excluded.message")
        .bind(guild, kind, channel(`${kind}_channel`), message(`${kind}_message`)).run();
    }
    if (color) await env.DB.prepare("INSERT OR REPLACE INTO guild_style (guild_id, color) VALUES (?, ?)").bind(guild, parseInt(color, 16)).run();
    else await env.DB.prepare("DELETE FROM guild_style WHERE guild_id = ?").bind(guild).run();
    return go(`${BASE}/server/${guild}?saved=1`, [], 303);
  }

  const [level, mod, greets, style] = await Promise.all([
    bot.levelSettings(guild),
    env.DB.prepare("SELECT log_channel_id, warn_days FROM mod_config WHERE guild_id = ?").bind(guild).first<{ log_channel_id: string | null; warn_days: number | null }>(),
    env.DB.prepare("SELECT kind, channel_id, message FROM greetings WHERE guild_id = ?").bind(guild).all<Greet>(),
    env.DB.prepare("SELECT color FROM guild_style WHERE guild_id = ?").bind(guild).first<{ color: number }>(),
  ]);
  const pick = (name: string, label: string, chosen: string | null | undefined, none: string) =>
    `<label>${label}<select name="${name}"><option value="">${none}</option>${channels.map((c) => `<option value="${c.id}"${c.id === chosen ? " selected" : ""}># ${escape(c.name)}</option>`).join("")}</select></label>`;
  const greeting = (kind: string, title: string) => {
    const g = greets.results.find((r) => r.kind === kind);
    return `<section class="panel"><h2>${title}</h2>${pick(`${kind}_channel`, "Channel", g?.channel_id, "Off")}<label>Message<textarea name="${kind}_message" rows="4" maxlength="2000" placeholder="Leave empty for the usual message">\n${escape(g?.message ?? "")}</textarea></label></section>`;
  };
  return page(info.name,
    `<p><a href="${BASE}">← Your servers</a></p>${url.searchParams.has("saved") ? `<p class="saved">Saved.</p>` : ""}
<form method="post" action="${BASE}/server/${guild}"><input type="hidden" name="csrf" value="${session.csrf}">
<div class="grid two">
<section class="panel"><h2>Leveling</h2><label class="check"><input type="checkbox" name="leveling"${level.enabled ? " checked" : ""}> Members earn XP</label>${pick("level_channel", "Level-up messages", level.channel_id, "Where the member is chatting")}</section>
<section class="panel"><h2>Moderation</h2>${pick("log_channel", "Moderation log", mod?.log_channel_id, "Off")}<label>Warnings last (days, 0 = forever)<input type="number" name="warn_days" min="0" max="365" value="${mod?.warn_days ?? 30}"></label></section>
${greeting("greet", "Welcome messages")}${greeting("boost", "Boost messages")}
<section class="panel wide"><h2>Look</h2><label>Colour of the bot's responses<input type="text" name="color" maxlength="7" placeholder="#3fbfbb" value="${style ? `#${style.color.toString(16).padStart(6, "0")}` : ""}"></label>
<p>Messages can use <code>{user}</code> <code>{server_name}</code> <code>{server_membercount}</code> <code>{embed:name}</code>. <b>/variables</b> lists them all.</p></section>
</div>
<p class="save"><button>Save changes</button></p></form>`, 200, "Server settings");
}
