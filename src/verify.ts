/** Roblox verification: /verify, /verifysetup, /unverify and the web pages of the sign-in. */
import { type Env, type Interaction, api, embeds, reply, has, isOwner, optionMap, PERM, DANGEROUS, type Result, ok, no, note } from "./discord.ts";

const ROBLOX = "https://apis.roblox.com/oauth/v1";
const now = () => Math.floor(Date.now() / 1000);
const random = () => [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");

interface Config { role_id: string; nickname: number }
interface Pending { state: string; guild_id: string; user_id: string; expires: number; roblox_id: string | null; roblox_name: string | null; roblox_display: string | null; confirm: string | null }

const HELP_URL = "https://bluzorrr.github.io/discord-bot/help.html";
const SIGN_IN = "Sign in with Roblox";

/** "Display [@username]" in Discord's 32 characters. The display name gives way first, as the username is the proof. */
export function nickname(display: string, username: string): string {
  const tag = ` [@${username}]`;
  return [...display].slice(0, Math.max(0, 32 - tag.length)).join("").trimEnd() + tag;
}

const config = (env: Env, guild: string) => env.DB.prepare("SELECT role_id, nickname FROM verify_config WHERE guild_id = ?").bind(guild).first<Config>();
/** Only the person who ran the command sees these, so their sign-in link stays theirs. */
const quiet = (result: Result, components: unknown[] = []) =>
  Response.json({ type: 4, data: { embeds: embeds(result), components, flags: 64, allowed_mentions: { parse: [] } } });

export const VERIFY_COMMANDS = ["verify", "verifysetup", "unverify"];

export async function verifyCommand(env: Env, ctx: ExecutionContext, i: Interaction, origin: string): Promise<Response> {
  const name = i.data!.name;
  const guild = i.guild_id!;
  const user = i.member!.user.id;

  if (name === "verifysetup") {
    if (!has(env, i, PERM.MANAGE_GUILD)) return reply("You need the Manage Server permission.");
    const o = optionMap(i.data!.options);
    const info = await api<{ owner_id: string; roles: { id: string; position: number; permissions: string; managed: boolean }[] }>(env, "GET", `/guilds/${guild}`);
    const role = info.roles.find((r) => r.id === o.role);
    if (!role || role.id === guild || role.managed || (BigInt(role.permissions) & DANGEROUS) !== 0n) return reply("Pick a normal role without moderation or admin permissions.");
    const top = Math.max(0, ...info.roles.filter((r) => i.member!.roles.includes(r.id)).map((r) => r.position));
    if (!isOwner(env, i) && info.owner_id !== user && role.position >= top) return reply("The role has to be below your highest role.");
    const nickname = o.nickname === "off" ? 0 : 1;
    await env.DB.prepare("INSERT OR REPLACE INTO verify_config (guild_id, role_id, nickname) VALUES (?, ?, ?)").bind(guild, role.id, nickname).run();
    let posted = "";
    if (o.channel) {
      const { name: server } = await api<{ name: string }>(env, "GET", `/guilds/${guild}`);
      try {
        await api(env, "POST", `/channels/${o.channel}/messages`, {
          content: `Welcome to **${server}**. Click the button below to verify with Roblox and gain access to the rest of the server.`,
          components: [{ type: 1, components: [
            { type: 2, style: 3, label: SIGN_IN, custom_id: "verify:start" },
            { type: 2, style: 5, label: "Need help?", url: HELP_URL },
          ] }],
          allowed_mentions: { parse: [] },
        });
        posted = ` I posted the verification message in <#${o.channel}>.`;
      } catch (err) {
        console.error(err);
        return reply(`The role is saved, but I couldn't post in <#${o.channel}>. Let me view it and send messages there, then run this again.`);
      }
    }
    return reply(`Verified members will get <@&${role.id}>${nickname ? " and the nickname RobloxDisplay [@RobloxUsername]" : ""}. Keep my role above it.${posted}`, "success");
  }

  if (name === "unverify") {
    const found = await env.DB.prepare("DELETE FROM verified WHERE guild_id = ? AND user_id = ? RETURNING roblox_name").bind(guild, user).first();
    await env.DB.prepare("DELETE FROM verify_states WHERE guild_id = ? AND user_id = ?").bind(guild, user).run();
    if (!found) return quiet(note("You aren't verified here."));
    const setup = await config(env, guild);
    if (setup) ctx.waitUntil(api(env, "DELETE", `/guilds/${guild}/members/${user}/roles/${setup.role_id}`).catch((err) => console.error(err)));
    return quiet(ok("Your Roblox account is unlinked."));
  }

  return signIn(env, i, origin);
}

/** The private reply with a sign-in link, used by /verify and by the button. Plain text, without status emojis. */
export async function signIn(env: Env, i: Interaction, origin: string): Promise<Response> {
  const guild = i.guild_id!;
  const user = i.member!.user.id;
  const say = (content: string, components: unknown[] = []) =>
    Response.json({ type: 4, data: { content, components, flags: 64, allowed_mentions: { parse: [] } } });

  if (!env.ROBLOX_CLIENT_ID || !env.ROBLOX_CLIENT_SECRET) return say("Verification isn't set up yet.");
  if (!(await config(env, guild))) return say("Verification isn't set up here yet. An admin needs to run `/verifysetup`.");
  const state = random();
  await env.DB.prepare("DELETE FROM verify_states WHERE expires < ? OR (guild_id = ? AND user_id = ?)").bind(now(), guild, user).run();
  await env.DB.prepare("INSERT INTO verify_states (state, guild_id, user_id, expires) VALUES (?, ?, ?, ?)").bind(state, guild, user, now() + 600).run();
  const url = `${ROBLOX}/authorize?${new URLSearchParams({
    client_id: env.ROBLOX_CLIENT_ID.trim(), redirect_uri: env.ROBLOX_REDIRECT ?? `${origin}/roblox/callback`, scope: "openid profile", response_type: "code", state,
  })}`;
  return say("Press the button and sign in with Roblox. The link works for 10 minutes and is only for you, so don't share it.",
    [{ type: 1, components: [{ type: 2, style: 5, label: SIGN_IN, url }] }]);
}

// --- web pages

export const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function page(title: string, body: string, status = 200): Response {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)}</title>
<style>body{margin:0;background:#232428;color:#dbdee1;font:16px/1.6 system-ui,sans-serif;padding:32px 16px}main{max-width:620px;margin:auto}h1{color:#fff;font-size:26px;border-bottom:4px solid #3fbfbb;padding-bottom:8px}h2{color:#fff;font-size:18px;margin-top:28px}a{color:#3fbfbb}details{background:#2b2d31;border-radius:8px;padding:10px 14px;margin:8px 0}summary{cursor:pointer}details b{color:#fff}code{background:#1e1f22;border-radius:4px;padding:2px 5px;overflow-wrap:anywhere}label{display:block;margin:12px 0}select,textarea,input[type=text],input[type=number]{display:block;width:100%;box-sizing:border-box;margin-top:4px;background:#1e1f22;color:#dbdee1;border:1px solid #3f4147;border-radius:8px;padding:10px;font:15px system-ui}.button,.card{display:inline-block;background:#3fbfbb;color:#111;border-radius:8px;padding:12px 22px;font-weight:600;text-decoration:none}.card{display:block;background:#2b2d31;color:#fff}.saved{background:#1f3d2b;border-radius:8px;padding:10px 14px}button.quiet{background:#3f4147;color:#dbdee1}button{background:#3fbfbb;color:#111;border:0;border-radius:8px;padding:12px 22px;font:600 16px system-ui;cursor:pointer}</style>
<main><h1>${escape(title)}</h1>${body}</main></html>`, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
    },
  });
}

const expired = () => page("Link expired", "<p>This sign-in link is no longer valid. Run <b>/verify</b> in Discord again.</p>", 400);

/** Roblox sends the person here after they sign in. They still have to confirm which Discord account gets linked. */
export async function robloxCallback(env: Env, url: URL): Promise<Response> {
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  const pending = state && await env.DB.prepare("SELECT * FROM verify_states WHERE state = ? AND expires > ?").bind(state, now()).first<Pending>();
  if (!pending) return expired();
  if (!code) return page("Not verified", "<p>The sign-in was cancelled. Run <b>/verify</b> in Discord to try again.</p>");

  const answer = await fetch(`${ROBLOX}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env.ROBLOX_CLIENT_ID!.trim(), client_secret: env.ROBLOX_CLIENT_SECRET!.trim(), grant_type: "authorization_code", code }),
  });
  const token = answer.ok ? ((await answer.json()) as { access_token?: string }).access_token : undefined;
  const info = token ? await fetch(`${ROBLOX}/userinfo`, { headers: { authorization: `Bearer ${token}` } }) : undefined;
  const roblox = info?.ok ? ((await info.json()) as { sub?: string; preferred_username?: string; nickname?: string; name?: string }) : undefined;
  if (!roblox?.sub || !roblox.preferred_username) {
    console.error(`Roblox sign-in failed: token ${answer.status}, userinfo ${info?.status ?? "not asked"}`);
    return page("Something went wrong", "<p>Roblox didn't complete the sign-in. Run <b>/verify</b> in Discord and try again.</p>", 502);
  }

  // A new secret that only this browser sees. Whoever made the link can't confirm on someone else's behalf.
  const confirm = random();
  await env.DB.prepare("UPDATE verify_states SET roblox_id = ?, roblox_name = ?, roblox_display = ?, confirm = ? WHERE state = ?")
    .bind(roblox.sub, roblox.preferred_username, roblox.nickname || roblox.name || roblox.preferred_username, confirm, pending.state).run();
  const [who, server] = await Promise.all([
    api<{ username: string }>(env, "GET", `/users/${pending.user_id}`),
    api<{ name: string }>(env, "GET", `/guilds/${pending.guild_id}`),
  ]);
  return page("Confirm your link",
    `<p>Roblox account: <b>${escape(roblox.preferred_username)}</b><br>Discord account: <b>${escape(who.username)}</b><br>Server: <b>${escape(server.name)}</b></p>
<p><b>Only continue if that Discord account is yours.</b> If someone else sent you this link, close this page.</p>
<form method="post" action="/roblox/confirm"><input type="hidden" name="confirm" value="${confirm}"><button>Yes, link my account</button></form>`);
}

export async function robloxConfirm(env: Env, req: Request): Promise<Response> {
  const confirm = new URLSearchParams(await req.text()).get("confirm");
  // Deleted as it is read, so it can only be used once.
  const p = confirm && await env.DB.prepare("DELETE FROM verify_states WHERE confirm = ? AND expires > ? RETURNING *").bind(confirm, now()).first<Pending>();
  if (!p) return expired();
  const setup = await config(env, p.guild_id);
  if (!setup) return page("Not verified", "<p>Verification was turned off in that server.</p>", 400);
  const taken = await env.DB.prepare("SELECT user_id FROM verified WHERE guild_id = ? AND roblox_id = ? AND user_id != ?").bind(p.guild_id, p.roblox_id, p.user_id).first();
  if (taken) return page("Already linked", "<p>That Roblox account is linked to another member of this server. They need to run <b>/unverify</b> first.</p>", 409);
  const member = `/guilds/${p.guild_id}/members/${p.user_id}`;
  try {
    await api(env, "PUT", `${member}/roles/${setup.role_id}`, undefined, "Roblox verification");
  } catch (err) {
    console.error(err);
    return page("Almost there", "<p>I couldn't give you the role. Ask an admin to move my role above it, then run <b>/verify</b> again.</p>", 502);
  }
  await env.DB.prepare("INSERT OR REPLACE INTO verified (guild_id, user_id, roblox_id, roblox_name, at) VALUES (?, ?, ?, ?, ?)")
    .bind(p.guild_id, p.user_id, p.roblox_id, p.roblox_name, now()).run();
  // The server owner and members above the bot can't be renamed; verification still counts.
  if (setup.nickname) await api(env, "PATCH", member, { nick: nickname(p.roblox_display || p.roblox_name!, p.roblox_name!) }, "Roblox verification").catch((err) => console.error(err));
  return page("You're verified", `<p>Linked to <b>${escape(p.roblox_name!)}</b>. You can close this page and go back to Discord.</p>`);
}

const CONTACT = "send a direct message to <b>bluzor.</b> on Discord";

export const homePage = () => page("Discord bot",
  `<p>A Discord bot for moderation, leveling, giveaways and Roblox verification.</p><p><a href="/help">Commands</a> · <a href="/privacy">Privacy policy</a> · <a href="/terms">Terms of service</a></p>`);

export const privacyPage = () => page("Privacy policy", `<p>Last updated: 29 December 2026.</p>
<h2>Roblox sign-in</h2><p>If you use <b>/verify</b>, Roblox tells the bot your Roblox user ID, username and display name (used for your nickname). The bot stores the ID and username with your Discord user ID and the server's ID. It never sees your Roblox password. The sign-in token is used once to read those details and is not stored. Unfinished sign-ins expire after 10 minutes.</p>
<h2>Other data the bot keeps</h2><p>Discord IDs; moderation records (action, reason, who did it, when); leveling XP; giveaway entries and winners; a count of messages sent today (for giveaway requirements); and server settings. Messages starting with <b>b!</b> are read to run the command. Message text is kept for up to 6 hours so moderators can see what was just deleted or edited (<b>/snipe</b>), then erased; a deleted or edited message can be shown for up to 1 hour. Messages that reach a server's star count are copied to its starboard. Application answers are kept until the server deletes that application. If you sign in to the web dashboard, your Discord ID, username and the names and IDs of the servers you can manage are kept for up to 1 day, with a cookie that keeps you signed in. Ratings and feedback from <b>/rate</b> are stored with your Discord ID and sent to the bot's owner. Short technical error logs are kept for a few days.</p>
<h2>Who sees it</h2><p>It is used only to run the bot's features in the server concerned. It is not sold or shared for advertising. It is processed by Discord, Roblox and Cloudflare, which hosts the bot.</p>
<h2>Deleting your data</h2><p>Run <b>/unverify</b> to delete your Roblox link in a server. For anything else, ${CONTACT}. Moderation records may be kept by a server to enforce its rules.</p>`);

export const termsPage = () => page("Terms of service", `<p>Last updated: 29 December 2026.</p>
<p>By using this bot you agree to these terms.</p>
<h2>Use</h2><p>Follow the rules of Discord, Roblox and the server you are in. Only link a Roblox account that is yours. Don't try to abuse, overload or break the bot.</p>
<h2>Service</h2><p>The bot is free and provided as it is, with no guarantee that it will always be available or free of mistakes. Features can change or stop at any time. Server admins decide how its moderation and giveaway features are used. The bot is not affiliated with or endorsed by Roblox or Discord.</p>
<h2>Contact</h2><p>To ask a question or report a problem, ${CONTACT}.</p>`);
