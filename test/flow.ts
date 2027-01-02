import assert from "node:assert";
import { readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker, { Gateway } from "../src/index.ts";
import { body, layout, embeds } from "../src/discord.ts";
import { nickname } from "../src/verify.ts";
import * as xp from "../src/xp.ts";
import { runPrefix } from "../src/prefix.ts";
import { INSULTS } from "../src/automod.ts";

const d1 = new DatabaseSync(":memory:");
d1.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
const DB = { prepare: (q: string) => { let a: any[] = []; const s = {
  bind: (...v: any[]) => ((a = v), s),
  first: async () => d1.prepare(q).get(...a) ?? null,
  all: async () => ({ results: d1.prepare(q).all(...a) }),
  run: async () => ({ meta: { changes: Number(d1.prepare(q).run(...a).changes) } }),
}; return s; } };

// Durable Object storage
const own = new DatabaseSync(":memory:");
const kv = new Map<string, any>();
let alarm: number | null = null;
const storage = {
  sql: { exec: (q: string, ...a: any[]) => { const rows = own.prepare(q).all(...a); return { toArray: () => rows }; } },
  get: async (k: string) => kv.get(k),
  put: async (k: any, v?: any) => { for (const [key, value] of typeof k === "string" ? [[k, v]] : Object.entries(k)) kv.set(key as string, value); },
  delete: async (k: string | string[]) => { for (const key of [k].flat()) kv.delete(key); },
  getAlarm: async () => alarm,
  setAlarm: async (t: number) => { alarm = t; },
};

const sent: any[] = [];
const socket: any = { listeners: {} as any, accept() {}, close() {}, send: (m: string) => sent.push(JSON.parse(m)), addEventListener(t: string, f: any) { this.listeners[t] = f; } };
let channelRules: any[] = [];
const botPerms = { value: "0" };
/** All the text in a message, whether it uses embeds or Components V2. */
const read = (p: any): string => {
  const found: string[] = p.content ? [p.content] : [];
  for (const e of p.embeds ?? []) found.push([e.title, e.description].join(" "));
  const walk = (list: any[] = []) => { for (const c of list) { if (c.type === 10) found.push(c.content); walk(c.components); } };
  walk(p.components);
  return found.join("\n");
};
const calls: string[] = []; const edits: string[] = []; const sentOut: any[] = [];
const dashRoles = ["boss"];
const PNG = readFileSync(new URL("./avatar.png", import.meta.url));
globalThis.fetch = (async (url: string, init: any) => {
  if (url.startsWith("https://gateway.discord.gg")) return { webSocket: socket };
  if (url === "https://apis.roblox.com/oauth/v1/token") return Response.json({ access_token: "rb" });
  if (url === "https://apis.roblox.com/oauth/v1/userinfo") return Response.json({ sub: "555", preferred_username: "Builder<Man>", nickname: "Bob" });
  if (url.startsWith("https://cdn.discordapp.com")) return new Response(PNG);
  const path = url.replace("https://discord.com/api/v10", "");
  if (path === "/oauth2/token") return Response.json({ access_token: "user-token" });
  const bearer = init.headers?.authorization === "Bearer user-token";
  if (bearer && path === "/users/@me") return Response.json({ id: "700000000000000001", username: "dash<user>" });
  if (bearer && path === "/users/@me/guilds") return Response.json([{ id: "900000000000000001", name: "Mine", owner: false, permissions: "32" }, { id: "900000000000000002", name: "Member only", owner: false, permissions: "0" }]);
  if (path === "/users/@me/guilds?limit=200") return Response.json([{ id: "900000000000000001", name: "Mine", icon: "abc" }, { id: "900000000000000002", name: "Member only", icon: null }]);
  if (path === "/guilds/900000000000000001") return Response.json({ name: "Mine", owner_id: "x", roles: [{ id: "900000000000000001", name: "@everyone", position: 0, permissions: "0" }, { id: "boss", name: "Boss", position: 5, permissions: String(32n | 4n | (1n << 28n) | 3072n) }, { id: "800000000000000001", name: "Member", position: 1, permissions: "0" }, { id: "800000000000000002", name: "Admin", position: 2, permissions: "8" }, { id: "botrole", name: "Bot", position: 10, permissions: "8" }] });
  if (path === "/guilds/900000000000000001/members/app") return Response.json({ roles: ["botrole"] });
  if (path === "/guilds/900000000000000001/members/700000000000000001") return Response.json({ roles: dashRoles });
  if (path.startsWith("/guilds/900000000000000001/members/search")) return Response.json([{ user: { id: "700000000000000009", username: "spammer" } }]);
  if (path === "/guilds/900000000000000001/channels") return Response.json([{ id: "555", name: "general", type: 0, position: 0 }]);
  calls.push(`${init.method} ${path}`);
  if (init.method !== "GET" && init.body) {
    const form = init.body instanceof FormData;
    const payload = JSON.parse(form ? (init.body.get("payload_json") as string) : init.body);
    sentOut.push({ path, payload, file: form ? Buffer.from(await init.body.get("files[0]").arrayBuffer()) : null });
    if (path.startsWith("/webhooks")) edits.push(read(payload));
  }
  if (path === "/users/@me/channels") return Response.json({ id: "dm" });
  if (path.startsWith("/users/")) return Response.json({ id: "123456789012345678", username: "bluzor.", avatar: null });
  if (path === "/guilds/g") return Response.json({ name: "Test Server", owner_id: "owner", roles: [{ id: "g", name: "role g", position: 0, permissions: String(1n << 31n) }, { id: "mod", name: "role mod", position: 5, permissions: String(1n << 40n) }, { id: "low", name: "role low", position: 1, permissions: "0" }, { id: "bot", name: "role bot", position: 9, permissions: botPerms.value }, { id: "22222222222222222", name: "role 22222222222222222", position: 2, permissions: "0" }] });
  if (path === "/guilds/g/members/app") return Response.json({ roles: ["bot"] });
  if (path === "/guilds/g/roles" && init.method === "POST") return Response.json({ id: "33333333333333333" });
  if (path.startsWith("/webhooks") && init.body instanceof FormData) return Response.json({ attachments: [{ url: "https://cdn.discordapp.com/attachments/1/2/image.png?ex=1" }] });
  if (init.method === "POST" && path.endsWith("/messages")) return Response.json({ id: "msg1" });
  if (path === "/guilds/g?with_counts=true") return Response.json({ id: "1583459955586105447", name: "Test Server", icon: "abc", owner_id: "owner", roles: [{}], approximate_member_count: 14, premium_tier: 1, premium_subscription_count: 2 });
  if (path === "/guilds/g/channels") return Response.json([{ type: 0 }, { type: 0 }, { type: 2 }, { type: 4 }]);
  if (path === "/guilds/g/threads/active") return Response.json({ threads: [{}] });
  if (path === "/channels/p") return Response.json({ type: 0, permission_overwrites: channelRules });
  if (path === "/guilds/g/auto-moderation/rules" && init.method === "GET") return Response.json([{ id: "old", name: "Guard: spam", creator_id: "app", trigger_type: 3 }, { id: "theirs", name: "x", creator_id: "someone", trigger_type: 1 }]);
  if (path.startsWith("/guilds/g/members?")) return Response.json([{ user: { id: "1" }, roles: [] }, { user: { id: "2", bot: true }, roles: [] }]);
  if (path === "/guilds/g/members/victim" || path === "/guilds/g/members/111111111111111111") return Response.json({ roles: ["low"] });
  if (path === "/guilds/g/members/boss") return Response.json({ roles: ["mod"] });
  if (path === "/guilds/g/roles") return Response.json([{ id: "r1", permissions: "0", managed: false }, { id: "bad", permissions: "8", managed: false }]);
  return Response.json({});
}) as any;

const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
const hex = (b: ArrayBuffer) => Buffer.from(b).toString("hex");
const env: any = { DB, FAST_MS: "0", TIP_CHANCE: "0", DISCORD_TOKEN: "x", DISCORD_APPLICATION_ID: "app", DISCORD_PUBLIC_KEY: hex(await crypto.subtle.exportKey("raw", pair.publicKey)) };
const bot = new Gateway({ storage } as any, env);
env.GATEWAY = { idFromName: () => 1, get: () => bot };
env.SELF = { run: (m: any) => runPrefix(env, m) };

async function run(name: string, options: any[] = [], permissions = String(1n << 3n)) {
  const body = JSON.stringify({ type: 2, token: "t", guild_id: "g", channel_id: "c", member: { user: { id: "me" }, roles: ["mod"], permissions }, data: { name, options } });
  const sig = hex(await crypto.subtle.sign("Ed25519", pair.privateKey, new TextEncoder().encode("1" + body)));
  const pending: Promise<any>[] = [];
  const res = await worker.fetch(new Request("https://b/", { method: "POST", body, headers: { "x-signature-ed25519": sig, "x-signature-timestamp": "1" } }), env, { waitUntil: (p: any) => pending.push(p) } as any);
  await Promise.all(pending);
  const json = (await res.json()) as any;
  const first = read(json.data);
  return first.includes("clurkyLoading") ? edits.at(-1)! : first;
}
const u = (value: string) => [{ name: "user", value }];

// moderation
assert.match(await run("ban", u("victim"), "0"), /permission/);
assert.match(await run("ban", u("boss")), /equal to or above/);
assert.match(await run("ban", u("owner")), /owner/);
assert.ok(!calls.some((c) => c.startsWith("PUT /guilds/g/bans")));
await run("modlog", [{ name: "channel", value: "log" }]);
assert.match(await run("ban", u("victim")), /Successfully banned/);
assert.ok(calls.includes("PUT /guilds/g/bans/victim") && calls.includes("POST /channels/log/messages"));
assert.ok(sentOut.some((m) => m.path === "/channels/dm/messages" && JSON.stringify(m.payload).includes("clurkyExclamation")));
await run("warnexpiry", [{ name: "days", value: 7 }]);
const warned = await run("warn", u("victim"));
assert.match(warned, /clurkySuccess.*Successfully warned[\s\S]*Case: [0-9a-f]{8}[\s\S]*last 24 hours[\s\S]*\*\*: ban by <@me> <t:\d+:R>/);
const ids = (action: string) => d1.prepare("SELECT id FROM cases WHERE action=? ORDER BY rowid DESC").all(action).map((r: any) => r.id as string);
const revert = (id: string, perms?: string) => run("revert-case", [{ name: "case_id", value: id }], perms);
const banId = ids("ban")[0];
assert.match(await revert(banId, "0"), /need the permission to ban/);
assert.match(await revert(banId), /reverted and deleted/);
assert.ok(calls.includes("DELETE /guilds/g/bans/victim"));
assert.match(await revert(banId), /no case/);
await run("clearwarnings", u("victim"));
assert.match(await revert(ids("clearwarnings")[0]), /Restored/);
assert.match(await run("warnings", u("victim")), /Warnings: bluzor\.[\s\S]*Expires/);
d1.exec("UPDATE cases SET expires_at = 1 WHERE action='warn'");
assert.match(await run("warnings", u("victim")), /No active warnings/);
for (let n = 0; n < 6; n++) await run("warn", u("victim"));
await run("warnings", u("victim"));
assert.equal(sentOut.at(-1).payload.components.at(-1).components.length, 2);
await run("modstats", u("me"));
assert.match(read(sentOut.at(-1).payload), /\*\*Warns\*\*\nLast 7 days: \*\*7\*\*/);
env.OWNER_ID = "me";
assert.match(await run("kick", u("boss"), "0"), /Successfully kicked/);
assert.match(await run("modlog", [{ name: "channel", value: "log" }], "0"), /logged/);
delete env.OWNER_ID;
assert.match(await run("warnings", u("victim")), /No reason given/);

// gateway and leveling
await bot.ensure();
await bot.alarm();
const gw = async (m: any) => { socket.listeners.message({ data: JSON.stringify(m) }); await new Promise((r) => setImmediate(r)); };
await gw({ op: 10, d: { heartbeat_interval: 1_000_000 } });
assert.equal(sent[0].op, 2);
assert.equal(sent[0].d.intents, 1 | 2 | 4 | 128 | 512 | 1024 | 32768);
await gw({ op: 0, s: 1, t: "READY", d: { session_id: "S", resume_gateway_url: "wss://gateway.discord.gg" } });
assert.equal((d1.prepare("SELECT state FROM bot_status").get() as any).state, "connected");
await gw({ op: 0, s: 2, t: "MESSAGE_CREATE", d: { guild_id: "g", channel_id: "c", type: 0, author: { id: "early" } } });
await run("rank", u("early"));
await run("levels", [{ name: "on", options: [] }]);
await gw({ op: 0, s: 2, t: "MESSAGE_CREATE", d: { guild_id: "g", channel_id: "c", type: 0, author: { id: "chatter" } } });
await run("rank", u("chatter"));
const ranked = sentOut.at(-1);
assert.equal(ranked.payload.attachments[0].filename, "rank.png");
assert.deepEqual(ranked.payload.embeds, []);
writeFileSync("/tmp/rank0.png", ranked.file);
assert.match(await run("levelrole", [{ name: "add", options: [{ name: "level", value: 1 }, { name: "role", value: "bad" }] }]), /normal role/);
await run("levelrole", [{ name: "add", options: [{ name: "level", value: 1 }, { name: "role", value: "r1" }] }]);
xp.setXp(storage.sql, "g", "chatter", 99);
own.exec("UPDATE xp SET last = 0");
await gw({ op: 0, s: 3, t: "MESSAGE_CREATE", d: { guild_id: "g", channel_id: "c", type: 0, author: { id: "chatter" } } });
await bot.alarm();
assert.ok(calls.includes("PUT /guilds/g/members/chatter/roles/r1") && calls.includes("POST /channels/c/messages"));
const levelUp = sentOut.findLast((m) => m.path === "/channels/c/messages")!;
assert.match(levelUp.payload.content, /has reached level \*\*1\*\*\. GG!/);
assert.deepEqual(levelUp.payload.embeds, []);
assert.deepEqual(levelUp.payload.allowed_mentions, { parse: [], users: ["chatter"] }); // pings the member
writeFileSync("/tmp/levelup.png", levelUp.file);
for (const [id, amount] of [["2", 400], ["3", 180], ["4", 90], ["5", 60], ["6", 20]] as const) xp.setXp(storage.sql, "g", id, amount);
await run("leaderboard");
const board = sentOut.at(-1);
assert.match(read(board.payload), /### Test Server/);
assert.equal(board.payload.flags, 32768);
assert.equal(board.payload.content, null);
assert.deepEqual(board.payload.embeds, []);
assert.equal(board.payload.components.at(-1).components.length, 2);
writeFileSync("/tmp/leaderboard.png", board.file);
// b! commands
const V = "111111111111111111";
const say = async (content: string, roles = ["mod"]) => {
  const before = sentOut.length;
  await gw({ op: 0, s: 9, t: "MESSAGE_CREATE", d: { id: "999999999999999999", guild_id: "g", channel_id: "p", type: 0, content, author: { id: "me" }, member: { roles }, mentions: [{ id: V, username: "victim_1", avatar: null }] } });
  await bot.alarm();
  return sentOut.slice(before).filter((m) => m.path.startsWith("/channels/p/")).map((m) => read(m.payload)).at(-1) ?? "";
};
assert.match(await say("b!warn"), /Command: b!warn[\s\S]*b!warn <user> \[reason\]/);
assert.match(await say("b!timeout <@" + V + "> soon"), /Command: b!timeout/);
assert.match(await say("b!warn <@" + V + "> being rude"), /Successfully warned victim\\_1/);
assert.match(await say("B!warnings " + V), /Warnings: [\s\S]*being rude/);
assert.match(await say("b!warn <@" + V + ">", []), /permission/);
assert.match(await say("b!help"), /b!ban/);
assert.match(await say("b!levels on", []), /Manage Server/);
assert.match(await say("b!leaderboard", []), /Test Server/);
assert.equal(await say("b!nothing"), "");
// b! channel rules
channelRules = [{ id: "g", type: 0, allow: "0", deny: String(1n << 31n) }];
assert.equal(await say("b!leaderboard", []), "");
assert.match(await say("b!leaderboard"), /Test Server/);
channelRules = [];
assert.match(await say("b!leaderboard", []), /Test Server/);

// automod
const automodCalls = () => calls.filter((c) => c.includes("auto-moderation"));
assert.match(await run("automod", [{ name: "state", value: "on" }, { name: "swearing", value: "block" }]), /5 rules/);
assert.ok(automodCalls().includes("PATCH /guilds/g/auto-moderation/rules/old"));
assert.match(await run("automod", [{ name: "state", value: "on" }, { name: "swearing", value: "allow" }]), /4 rules/);
assert.match(await run("automod", [{ name: "state", value: "off" }]), /removed my 1/);
assert.ok(!automodCalls().some((c) => c.includes("theirs")));
const hit = (t: string) => INSULTS.some((r) => new RegExp(r.replace("(?i)", ""), "i").test(t));
for (const bad of ["fuck you", "you are such a bitch", "<@123> idiot", "stfu"]) assert.ok(hit(bad), bad);
for (const fine of ["oh shit I forgot", "that was fucking great", "you did well", "what the fuck"]) assert.ok(!hit(fine), fine);

// role commands
const role = (id: string) => [{ name: "user", value: "victim" }, { name: "role", value: id }];
assert.match(await run("addrole", role("22222222222222222")), /Gave/);
assert.match(await run("addrole", role("bot")), /above your highest/);
assert.match(await run("delrole", role("22222222222222222"), "0"), /permission/);
assert.match(await run("moverole", [{ name: "role", value: "22222222222222222" }, { name: "where", value: "below" }, { name: "other", value: "low" }]), /Moved/);
assert.match(await run("rolebots", [{ name: "role", value: "22222222222222222" }]), /all bots/);
await bot.alarm();
assert.ok(calls.includes("PUT /guilds/g/members/2/roles/22222222222222222") && !calls.includes("PUT /guilds/g/members/1/roles/22222222222222222"));
assert.match(await say("b!addrole"), /Command: b!addrole/);

// giveaways
async function interact(type: number, data: any, { user = "me", roles = ["mod"], permissions = String(1n << 3n), message }: any = {}) {
  const body = JSON.stringify({ type, token: "t", guild_id: "g", channel_id: "c", message, member: { user: { id: user, primary_guild: null }, roles, permissions }, data });
  const sig = hex(await crypto.subtle.sign("Ed25519", pair.privateKey, new TextEncoder().encode("1" + body)));
  const pending: Promise<any>[] = [];
  const res = await worker.fetch(new Request("https://b/", { method: "POST", body, headers: { "x-signature-ed25519": sig, "x-signature-timestamp": "1" } }), env, { waitUntil: (p: any) => pending.push(p) } as any);
  await Promise.all(pending);
  if (!res.headers.get("content-type")?.includes("multipart")) return (await res.json()) as any;
  const parts = await res.formData();
  return { ...JSON.parse(parts.get("payload_json") as string), file: (parts.get("files[0]") as Blob).size };
}
const opts = (o: Record<string, any>) => Object.entries(o).map(([name, value]) => ({ name, value }));
const gwRun = (sub: string, o: Record<string, any> = {}, who = {}) => interact(2, { name: "gw", options: [{ name: sub, options: opts(o) }] }, who);
const click = (custom_id: string, extra: any = {}, who: any = {}) => interact(3, { custom_id, ...extra }, who);
const form = (custom_id: string, values: Record<string, string>, who: any = {}) => interact(5, { custom_id, components: Object.entries(values).map(([id, value]) => ({ components: [{ custom_id: id, value }] })) }, who);
const text = (r: any) => JSON.stringify(r.data);

assert.match(text(await gwRun("create", { prize: "Nitro", winners: 1, duration: "soon" })), /duration like/);
assert.match(text(await gwRun("create", { prize: "Nitro", winners: 1, duration: "1h" }, { permissions: "0", roles: [] })), /host role/);
assert.match(text(await gwRun("create", { prize: "Nitro", winners: 1, duration: "1h", winner_role: "mod" })), /moderation or admin/);
const made = await gwRun("create", { prize: "Nitro", winners: 1, duration: "31d", daily_messages: 5, bypass_role: "mod", winner_role: "low", dm_winner: "on" });
assert.match(read(made.data), /click "Start"/);
assert.match(read(made.data), /Duration: \*\*31 days/);
const gid = text(made).match(/gw:start:(\w+)/)![1];
assert.match(text(await click(`gw:start:${gid}`, {}, { user: "other" })), /Only the person/);
const onPreview = { message: { id: "prev", flags: 0 } };
const panel = { message: { id: "panel", flags: 64 } };
const menu = await click(`gw:edit:${gid}`, {}, onPreview);
assert.equal(menu.data.flags, 64);
assert.equal(menu.data.components.length, 2);
assert.equal((await click(`gw:menu:${gid}:a`, { values: ["winners"] }, panel)).type, 9);
assert.match(text(await form(`gw:set:${gid}:winners`, { v: "1" }, panel)), /Updated/);
assert.ok(calls.includes("PATCH /channels/c/messages/prev"));
assert.equal((await click(`gw:custom:${gid}`, {}, onPreview)).type, 9);
assert.match(text(await form(`gw:customform:${gid}`, { title: "Big one", text: "Go!", color: "#ff0000", content: "" }, onPreview)), /Big one/);
assert.match(text(await form(`gw:claimform:${gid}`, { v: "1h" }, onPreview)), /Claim Time: \*\*1 hour/);
assert.equal((await click(`gw:start:${gid}`, {}, onPreview)).type, 6);
await new Promise((r) => setTimeout(r, 900));
assert.ok(calls.includes("DELETE /webhooks/app/t/messages/@original"));
const posted = sentOut.findLast((m) => m.path === "/channels/c/messages")!;
assert.equal(posted.payload.components.at(-1).components[1].label, "Participants");

const victim = { user: "victim", roles: ["low"], permissions: "0" };
assert.match(text(await click(`gw:enter:${gid}`, {}, victim)), /need 5 messages/);
assert.match(text(await gwRun("blacklist", { user: "victim" })), /can't win or enter/);
assert.match(text(await click(`gw:enter:${gid}`, {}, victim)), /not allowed/);
assert.match(text(await gwRun("blacklist", { user: "victim" })), /off the blacklist/);
for (let n = 0; n < 5; n++) await gw({ op: 0, s: 5, t: "MESSAGE_CREATE", d: { guild_id: "g", channel_id: "c", type: 0, author: { id: "victim" } } });
assert.match(text(await click(`gw:enter:${gid}`, {}, victim)), /in with 1 entry/);
assert.match(text(await click(`gw:people:${gid}:0`, {}, { message: { id: "msg1", flags: 0 } })), /<@victim>/);

const act = (action: string, value = "") => interact(4, { name: "gw", options: [{ name: action, options: [{ name: "giveaway", value, focused: true }] }] });
assert.equal((await act("delete")).data.choices.length, 1);
own.exec("UPDATE gw SET ends_at = 1 WHERE state = 'active'");
await bot.alarm();
const result = sentOut.findLast((m) => m.path === "/channels/c/messages")!;
assert.match(result.payload.content, /<@victim>/);
assert.match(JSON.stringify(result.payload.components), /gw:claim/);
assert.ok(!calls.includes("PUT /guilds/g/members/victim/roles/low"));
assert.match(text(await click(`gw:claim:${gid}`, {}, { user: "other" })), /isn't yours/);
assert.match(text(await click(`gw:claim:${gid}`, {}, victim)), /You claimed/);
await bot.alarm();
assert.ok(calls.includes("PUT /guilds/g/members/victim/roles/low"));
assert.equal((await act("reroll")).data.choices.length, 1);
await gwRun("reroll", { giveaway: gid });
await new Promise((r) => setTimeout(r, 50));
assert.match(edits.at(-1)!, /already won/);

// unclaimed prizes move on
const second = await gwRun("create", { prize: "Role", winners: 1, duration: "1h" });
const g2 = text(second).match(/gw:start:(\w+)/)![1];
await form(`gw:claimform:${g2}`, { v: "1m" }, onPreview);
await click(`gw:start:${g2}`, {}, onPreview);
await new Promise((r) => setTimeout(r, 900));
await click(`gw:enter:${g2}`, {}, victim);
own.exec("UPDATE gw SET ends_at = 1 WHERE state = 'active'");
await bot.alarm();
own.exec("UPDATE won SET claim_by = 1 WHERE claimed = 0");
await bot.alarm();
assert.match(JSON.stringify(sentOut.findLast((m) => m.path === "/channels/c/messages")!.payload), /didn't claim/);

// server info, member count, nicknames
await interact(2, { name: "serverinfo" }, { permissions: "0" });
await new Promise((r) => setTimeout(r, 800));
assert.match(read(sentOut.at(-1).payload), /\*\*Members:\*\* 14[\s\S]*Text Channels:\*\* 2[\s\S]*Threads:\*\* 1/);
assert.match(await say("b!membercount", []), /Members:\*\* 14/);
const nick = (user: string, nickname: string, permissions?: string) => run("setnick", [{ name: "user", value: user }, { name: "nickname", value: nickname }], permissions);
assert.match(await nick("victim", "New", "0"), /permission/);
assert.match(await nick("victim", "New"), /Changed the nickname/);
assert.ok(calls.includes("PATCH /guilds/g/members/victim"));
assert.match(await say("b!setnick <@" + V + "> Two Words"), /Two Words/);
assert.equal(sentOut.findLast((m) => m.path === `/guilds/g/members/${V}`)!.payload.nick, "Two Words");

// Roblox verification
env.ROBLOX_CLIENT_ID = "cid";
env.ROBLOX_CLIENT_SECRET = "secret";
const slash = (name: string, o: Record<string, any> = {}, who = {}) => interact(2, { name, options: opts(o) }, who);
const member = { user: "victim", roles: ["low"], permissions: "0" };
assert.match(text(await slash("verify", {}, member)), /verifysetup/);
assert.match(text(await slash("verifysetup", { role: "mod" })), /without moderation/);
assert.match(text(await slash("verifysetup", { role: "low" }, member)), /Manage Server/);
env.OWNER_ID = "me";
assert.match(text(await slash("verifysetup", { role: "low", channel: "v" })), /posted the verification message/);
const panelSent = sentOut.findLast((m) => m.path === "/channels/v/messages")!.payload;
assert.equal(panelSent.components[0].components[0].label, "Sign in with Roblox");
assert.ok(!panelSent.content.includes("!") && !panelSent.embeds);
const pressed = await click("verify:start", {}, member);
assert.equal(pressed.data.flags, 64);
assert.match(pressed.data.components[0].components[0].url, /^https:\/\/apis\.roblox\.com/);
delete env.OWNER_ID;
const started = await slash("verify", {}, member);
assert.equal(started.data.flags, 64);
const link = new URL(started.data.components[0].components[0].url);
assert.equal(link.searchParams.get("redirect_uri"), "https://b/roblox/callback");
const web = async (path: string, init?: any) => {
  const res = await worker.fetch(new Request(`https://b${path}`, init), env, { waitUntil: () => {} } as any);
  return { status: res.status, html: await res.text() };
};
assert.match((await web("/privacy")).html, /Privacy policy/);
assert.match((await web("/terms")).html, /Terms of service/);
assert.match((await web("/bot/tos")).html, /Terms of <span>service/);
assert.match((await web("/bot/policy")).html, /Privacy <span>policy/);
assert.match((await web("/roblox/callback?state=wrong&code=x")).html, /Link expired/);
const back = await web(`/roblox/callback?code=x&state=${link.searchParams.get("state")}`);
assert.match(back.html, /Builder&lt;Man&gt;/);
const secret = back.html.match(/name="confirm" value="(\w+)"/)![1];
assert.notEqual(secret, link.searchParams.get("state"));
const post = (value: string) => web("/roblox/confirm", { method: "POST", body: `confirm=${value}` });
assert.equal((await post(link.searchParams.get("state")!)).status, 400);
assert.match((await post(secret)).html, /verified/);
assert.ok(calls.includes("PUT /guilds/g/members/victim/roles/low"));
assert.equal((await post(secret)).status, 400);
assert.equal(sentOut.findLast((m) => m.path === "/guilds/g/members/victim")!.payload.nick, "Bob [@Builder<Man>]");
assert.equal(nickname("A very long display name", "ABCDEFGHIJKLMNOPQRST"), "A very l [@ABCDEFGHIJKLMNOPQRST]");
assert.match(text(await slash("unverify", {}, member)), /unlinked/);
assert.match(await say("b!verify", []), /\/verify/);

// custom embeds, welcome and boost messages, /send
const cmdRun = (name: string, options: any[] = [], who = {}) => interact(2, { name, options }, who);
const two = (group: string, sub: string, o: Record<string, any> = {}) => [{ name: group, options: [{ name: sub, options: opts(o) }] }];
const one = (sub: string, o: Record<string, any> = {}) => [{ name: sub, options: opts(o) }];
assert.match(text(await cmdRun("embed", one("create", { name: "hi" }), { permissions: "0" })), /Manage Messages/);
assert.match(text(await cmdRun("embed", one("create", { name: "has space" }))), /without spaces/);
assert.match(text(await cmdRun("embed", one("create", { name: "hi" }))), /Editing embed/);
assert.equal((await cmdRun("embed", two("edit", "description", { name: "hi" }))).type, 9);
const saved = await form("em:save:hi:description", { v: "Welcome {user_name} to {server_name}, you are the {server_membercount_ordinal}" });
assert.match(saved.data.embeds[0].description, /Welcome bluzor\. to Test Server, you are the 14th/);
assert.match(text(await form("em:save:hi:image", { v: "nope" })), /link starting with https/);
assert.match(text(await interact(4, { name: "send", options: [{ name: "embed", value: "h", focused: true }] })), /"hi"/);
assert.match(text(await cmdRun("set", two("greet", "channel", { channel: "w" }))), /will go to/);
assert.equal((await cmdRun("set", two("greet", "message"))).type, 9);
assert.match(text(await form("msg:greet", { v: "Hey {user} {embed:hi}" })), /saved/);
const welcomed = () => sentOut.filter((m) => m.path === "/channels/w/messages");
await cmdRun("test", one("greet"));
await new Promise((r) => setTimeout(r, 800));
assert.equal(welcomed().at(-1)!.payload.embeds.length, 1);
await gw({ op: 0, s: 9, t: "GUILD_MEMBER_ADD", d: { guild_id: "g", user: { id: "123456789012345679", username: "newbie", avatar: null } } });
await bot.alarm();
assert.match(welcomed().at(-1)!.payload.content, /Hey <@123456789012345679>/);
await cmdRun("set", two("boost", "channel", { channel: "w" }));
await cmdRun("set", two("boost", "message", { message: "{user_name} boosted!" }));
await gw({ op: 0, s: 10, t: "MESSAGE_CREATE", d: { guild_id: "g", channel_id: "c", type: 8, author: { id: "123456789012345679", username: "booster" } } });
await bot.alarm();
assert.equal(welcomed().at(-1)!.payload.content, "booster boosted!");
await cmdRun("set", two("custom", "embedcolor", { color: "#ff0000" }));
await cmdRun("variables");
await new Promise((r) => setTimeout(r, 800));
assert.equal(sentOut.at(-1).payload.components[0].accent_color, 0xff0000);
assert.match(await say("b!variables"), /server_membercount/);
assert.match(await say("b!send <#444444444444444444> hello {server_name}"), /can't send messages/);
env.OWNER_ID = "me";
await say("b!send <#444444444444444444> hello {server_name}");
delete env.OWNER_ID;
assert.equal(sentOut.findLast((m) => m.path === "/channels/444444444444444444/messages")!.payload.content, "hello Test Server");
assert.match(await say("b!embed list"), /\/embed/);
// cooldown: mods wait, admins don't; disabling keeps the written message
const sendAs = (permissions: string) => cmdRun("send", [{ name: "message", value: "yo" }, { name: "channel", value: "p" }], { permissions });
channelRules = [{ id: "mod", type: 0, allow: String((1n << 10n) | (1n << 11n)), deny: "0" }];
const mod = String((1n << 40n) | (1n << 10n) | (1n << 11n));
const sends = () => sentOut.filter((m) => m.path === "/channels/p/messages" && m.payload.content === "yo").length;
const wait = () => new Promise((r) => setTimeout(r, 800));
await sendAs(mod); await wait();
const after = sends();
await sendAs(mod); await wait();
assert.equal(sends(), after);
assert.match(read(sentOut.at(-1).payload), /again <t:\d+:R>/);
await sendAs(String(1n << 3n)); await wait();
await sendAs(String(1n << 3n)); await wait();
assert.equal(sends(), after + 2);
assert.match(text(await cmdRun("disable", one("greet"))), /are off/);
assert.match(text(await cmdRun("disable", one("greet"))), /already off/);
assert.ok((d1.prepare("SELECT message FROM greetings WHERE kind='greet'").get() as any).message);
assert.match(text(await cmdRun("disable", one("boost"), { permissions: "0" })), /Manage Server/);
assert.match(await say("b!variables", []), /Only moderators/);
assert.match(text(await cmdRun("reset", two("server", "embeds"))), /every/);
assert.match(text(await click("em:reset:all")), /Deleted all/);

// quick commands answer at once (nothing to get stuck on), and a failed edit is retried
delete env.FAST_MS;
const quick = await interact(2, { name: "membercount" });
assert.equal(quick.type, 4);
assert.doesNotMatch(JSON.stringify(quick), /clurkyLoading/);
assert.match(await say("b!membercount"), /14/);
const picture2 = await interact(2, { name: "rank" });
assert.equal(picture2.type, 4);
assert.equal(picture2.data.attachments[0].filename, "rank.png");
assert.ok(picture2.file > 1000);
const before = sentOut.length;
await say("b!rank");
assert.deepEqual(sentOut.slice(before).map((m) => m.payload.attachments?.[0].filename), ["rank.png"]); // no loading message
env.FAST_MS = "0";

// honeypot
assert.match(text(await cmdRun("honeypot", one("setup"), { permissions: "0" })), /Ban Members/);
const hpForm = await cmdRun("honeypot", one("setup"));
assert.equal(hpForm.type, 9);
assert.equal(hpForm.data.components.length, 5);
const submit = (action: string, extra: string[] = []) => interact(5, { custom_id: "hp:setup", components: [
  { type: 18, component: { custom_id: "channel", values: ["p"] } },
  { type: 18, component: { custom_id: "log", values: ["log"] } },
  { type: 18, component: { custom_id: "action", value: action } },
  { type: 18, component: { custom_id: "options", values: ["forward", "warning", "dm", ...extra] } },
  { type: 18, component: { custom_id: "experiments", values: ["warmer"] } },
] });
channelRules = [{ id: "bot", type: 0, allow: "0", deny: "0" }];
await submit("softban");
await wait();
assert.match(read(sentOut.at(-1).payload), /need .*Ban Members/);
channelRules = [];
botPerms.value = String((1n << 40n) | (1n << 2n) | (1n << 10n) | (1n << 11n) | (1n << 14n));
await submit("softban");
await wait();
assert.match(read(sentOut.at(-1).payload), /Honeypot set/);
const trapped = () => d1.prepare("SELECT * FROM honeypots").all() as any[];
assert.equal(trapped().length, 1);
const posted2 = sentOut.find((m) => m.path === "/channels/p/messages" && JSON.stringify(m.payload).includes("DO NOT SEND"));
assert.match(JSON.stringify(posted2!.payload), /Kicks: 0/);
await bot.alarm(); // loads the list
const seen = calls.length;
const spam = { op: 0, s: 11, t: "MESSAGE_CREATE", d: { id: "555", guild_id: "g", channel_id: "p", type: 0, content: "b!help", author: { id: "123456789012345680", username: "hacked_mod" }, member: { roles: ["mod"] } } };
await gw(spam);
await gw(spam);
await bot.alarm();
const acted = calls.slice(seen);
assert.equal(acted.filter((c) => c === "PUT /guilds/g/bans/123456789012345680").length, 1);
assert.ok(acted.includes("DELETE /guilds/g/bans/123456789012345680"));
assert.equal(trapped()[0].caught, 1);
assert.ok(d1.prepare("SELECT 1 FROM cases WHERE action='softban' AND user_id='123456789012345680'").get());
assert.match(await (async () => read(sentOut.findLast((m) => m.path === "/channels/log/messages")!.payload))(), /was softbanned/);
d1.prepare("UPDATE honeypots SET daily_at = 0").run();
await bot.alarm();
assert.ok(trapped()[0].warmer_id);
assert.match(text(await cmdRun("honeypot", one("disable", { channel: "p" }))), /.*/);
await wait();
assert.equal(trapped().length, 0);
botPerms.value = "0";

// xp commands: admins only, set by level, reset asks first
const xpRun = (opts2: any[], who = {}) => cmdRun("xp", opts2, who);
const member2 = "123456789012345690";
const total = () => (own.prepare("SELECT xp FROM xp WHERE guild_id='g' AND user_id=?").get(member2) as any)?.xp;
assert.match(text(await xpRun(one("add", { user: member2, amount: 50 }), { permissions: String(1n << 5n) })), /Only administrators/);
await xpRun(two("set", "level", { user: member2, level: 3 })); await wait();
assert.equal(total(), 475);
assert.match(read(sentOut.at(-1).payload), /level \*\*3\*\*/);
await xpRun(one("add", { user: member2, amount: 25 })); await wait();
assert.equal(total(), 500);
await xpRun(one("remove", { user: member2, amount: 9999 })); await wait();
assert.equal(total(), 0);
env.OWNER_ID = "me";
assert.match(await say("b!xp set level <@" + member2 + "> 2"), /level \*\*2\*\*/);
assert.match(await say("b!xp"), /b!xp set level <user> <level>/);
delete env.OWNER_ID;
const ask = await xpRun(two("reset", "server"));
assert.match(JSON.stringify(ask), /xp:reset:me/);
assert.match(text(await click("xp:reset:me", {}, { user: "other" })), /Only the admin/);
assert.equal(total(), 255);
assert.match(text(await click("xp:reset:me")), /has been reset/);
assert.equal(total(), undefined);

// role menus: set up in the embed editor, sent with /send, used by members
botPerms.value = String(1n << 28n);
const low = "22222222222222222";
await cmdRun("embed", one("create", { name: "colors" }));
await form("em:save:colors:description", { v: "Pick a colour" });
assert.match(text(await click("em:menu:colors", {}, { permissions: "0" })), /Manage Roles/);
assert.match(text(await click("em:menu:colors")), /No roles yet/);
env.OWNER_ID = "me";
const chosen = await click("rm:roles:colors", { values: [low, "mod", "low"] });
assert.match(chosen.data.content, /Left out:[\s\S]*mod>: it has moderation/);
const item = await click("rm:pick:colors", { values: [low] });
assert.equal(item.type, 9);
assert.match((await form(`rm:item:colors:${low}`, { label: "Blue", description: "Calm", emoji: "nope" })).data.content, /emoji didn't work/);
await form(`rm:item:colors:${low}`, { label: "Blue", description: "Calm", emoji: "🔵" });
await cmdRun("send", [{ name: "embed", value: "colors" }, { name: "channel", value: "p" }]);
await wait();
const menuPost = sentOut.findLast((m) => m.path === "/channels/p/messages")!.payload;
const dropdown = menuPost.components[0].components[0];
assert.equal(dropdown.placeholder, "Make a selection");
assert.equal(dropdown.options.find((o: any) => o.value === low).label, "Blue");
await interact(5, { custom_id: "rm:save:colors", components: [{ type: 18, component: { custom_id: "placeholder", value: "Your colour" } }, { type: 18, component: { custom_id: "mode", value: "one" } }] });
assert.equal(sentOut.findLast((m) => m.path === "/channels/p/messages/msg1")!.payload.components[0].components[0].placeholder, "Your colour");
delete env.OWNER_ID;
const before3 = calls.length;
const answer = await click("rr:colors", { values: [low] }, { user: "victim", roles: ["low"], permissions: "0" });
assert.equal(answer.type, 7);
const roleCalls = calls.slice(before3);
assert.ok(roleCalls.includes(`PUT /guilds/g/members/victim/roles/${low}`));
assert.ok(roleCalls.includes("DELETE /guilds/g/members/victim/roles/low")); // only one at a time
assert.match(read(sentOut.at(-1).payload), /Added[\s\S]*Removed/);
botPerms.value = "0";

// applications: set up, attach to an embed, apply over two pages, decide
botPerms.value = String((1n << 28n) | (1n << 10n) | (1n << 11n) | (1n << 14n));
env.OWNER_ID = "me";
channelRules = [];
const app = (action: string, name = "staff") => cmdRun("application", one(action, { name }));
assert.match(text(await cmdRun("application", one("create", { name: "staff" }), { user: "other", permissions: "0" })), /Manage Server/);
assert.match((await app("create")).data.content, /still needs questions and a review channel/);
await form("ae:q:staff", { questions: ["Why you?", "Timezone [short]", "Q3", "Q4", "Q5", "Tell us about a time you calmed an argument down in a server"].join("\n") });
await click("ae:channel:staff", { values: ["p"] });
await click("ae:role:staff", { values: [low] });
await cmdRun("embed", one("create", { name: "jobs" }));
await form("em:save:jobs:description", { v: "Apply below" });
assert.match((await click("em:apps:jobs")).data.content, /Which applications/);
await click("ae:embed:jobs", { values: ["staff"] });
await cmdRun("send", [{ name: "embed", value: "jobs" }, { name: "channel", value: "p" }]);
await wait();
assert.equal(sentOut.findLast((m) => m.path === "/channels/p/messages")!.payload.components[0].components[0].custom_id, "ap:menu:jobs");
delete env.OWNER_ID;
const applicant = { user: "victim", roles: ["low"], permissions: "0" };
const opened = await click("ap:menu:jobs", { values: ["staff"] }, applicant);
assert.equal(opened.type, 9);
assert.equal(opened.data.components.length, 5);
const filled = (n: number) => ({ components: Array.from({ length: n }, (_, k) => ({ type: 18, component: { custom_id: `a${k}`, value: "x".repeat(900) } })) });
const part1 = await click("ap:page:staff:0", filled(5), applicant);
assert.match(JSON.stringify(part1), /ap:next:staff:1/);
const next2 = await click("ap:next:staff:1", {}, applicant);
assert.equal(next2.data.components[0].label, "Question 6");
const mark = sentOut.length;
assert.match(text(await click("ap:page:staff:1", filled(1), applicant)), /application is in/);
const posts2 = sentOut.slice(mark).filter((m) => m.path === "/channels/p/messages");
assert.equal(posts2.length, 2); // too long for one message
const acceptId = posts2.at(-1)!.payload.components[0].components[0].custom_id;
assert.match(text(await click("ap:menu:jobs", { values: ["staff"] }, applicant)), /already applied/);
assert.match(text(await click(acceptId, {}, applicant)), /not a reviewer/);
void 0;
const verdict = await click(acceptId.replace("accept", "deny"), {});
assert.match(verdict.data.content, /Denied/);
await wait();
assert.match(text(await click(acceptId, {})), /already decided/);
assert.match(text(await click("ap:menu:jobs", { values: ["staff"] }, applicant)), /apply again <t:/);
await form("ae:l:staff", { cooldown: "0", pending: "2", level: "0", days: "0" });
assert.equal((await click("ap:menu:jobs", { values: ["staff"] }, applicant)).type, 9); // the new wait applies at once
await click("ap:page:staff:0", filled(5), applicant);
await click("ap:page:staff:1", filled(1), applicant);
const accept2 = sentOut.findLast((m) => m.payload.components?.[0]?.components?.[0]?.custom_id?.startsWith("ar:accept"))!.payload.components[0].components[0].custom_id;
const mark2 = calls.length;
await click(accept2, {});
await wait();
assert.ok(calls.slice(mark2).includes(`PUT /guilds/g/members/victim/roles/${low}`));
botPerms.value = "0";

// autoresponder, snipe, history, jail, starboard
delete env.FAST_MS;
env.OWNER_ID = "me";
channelRules = [];
const two2 = (name: string, subName: string, o: Record<string, any> = {}, who = {}) => cmdRun(name, [{ name: subName, options: opts(o) }], who);
const event = (t: string, d: any) => gw({ op: 0, s: 20, t, d });
const msg = (id: string, content: string, author = "123456789012345699") => event("MESSAGE_CREATE", { id, guild_id: "g", channel_id: "c", type: 0, content, author: { id: author, username: "sam" }, member: { roles: [] }, mentions: [] });

await two2("autoresponder", "add", { trigger: "Hi", response: "Hey {user}!" });
let mark3 = sentOut.length;
await msg("1", "this is fine"); // "hi" inside another word
await msg("2", "oh, HI there");
await bot.alarm();
const replies = sentOut.slice(mark3).filter((m) => m.path === "/channels/c/messages");
assert.equal(replies.length, 1);
assert.equal(replies[0].payload.content, "Hey <@123456789012345699>!");
assert.match(text(await two2("autoresponder", "list")), /hi/);
await two2("autoresponder", "add", { trigger: "yo", response: "Yo!", match: "inside" });
mark3 = sentOut.length;
await msg("3", "xyoz");
await bot.alarm();
assert.equal(sentOut.slice(mark3).filter((m) => m.payload.content === "Yo!").length, 1);
assert.match(text(await two2("autoresponder", "remove", { trigger: "hi" })), /Removed/);

await msg("10", "secret plan");
await event("MESSAGE_UPDATE", { id: "10", guild_id: "g", channel_id: "c", content: "new plan", edited_timestamp: "2026-01-01" });
await event("MESSAGE_DELETE", { id: "10", guild_id: "g", channel_id: "c" });
await event("MESSAGE_REACTION_REMOVE", { guild_id: "g", channel_id: "c", message_id: "10", user_id: "someone", emoji: { id: null, name: "🔥" } });
assert.match(read((await two2("snipe", "message")).data), /new plan/);
assert.match(read((await two2("snipe", "edit")).data), /secret plan[\s\S]*new plan/);
assert.match(read((await two2("snipe", "reaction")).data), /🔥/);
assert.match(text(await two2("snipe", "message", {}, { user: "other", permissions: "0" })), /Manage Messages/);

assert.match(read((await two2("history", "daily")).data), /last 24 hours[\s\S]*Case:/);
assert.match(read((await two2("history", "weekly")).data), /last 7 days/);

assert.match(text(await two2("jail", "add", { user: "victim" })), /setup/);
botPerms.value = String(1n << 28n);
await two2("jail", "setup", { role: "22222222222222222", channel: "p" });
await wait();
const mark4 = calls.length;
await two2("jail", "add", { user: "victim", reason: "spam" });
await wait();
assert.deepEqual(sentOut.findLast((m) => m.path === "/guilds/g/members/victim")!.payload.roles, ["22222222222222222"]);
assert.match(read((await two2("jail", "list")).data), /victim[\s\S]*spam/);
await event("GUILD_MEMBER_ADD", { guild_id: "g", user: { id: "victim" } });
assert.ok(calls.slice(mark4).includes("PUT /guilds/g/members/victim/roles/22222222222222222"));
await two2("jail", "remove", { user: "victim" });
await wait();
assert.ok(sentOut.findLast((m) => m.path === "/guilds/g/members/victim")!.payload.roles.includes("low"));
assert.match(read((await two2("jail", "list")).data), /Nobody/);
botPerms.value = "0";

await two2("starboard", "setup", { channel: "p", needed: 1 });
mark3 = calls.length;
await event("MESSAGE_REACTION_ADD", { guild_id: "g", channel_id: "c", message_id: "77", user_id: "fan", emoji: { id: null, name: "⭐" } });
await bot.alarm();
assert.ok(calls.slice(mark3).includes("GET /channels/c/messages/77"));
await two2("starboard", "allow", { channel: "555" });
assert.match(text(await two2("starboard", "channels")), /<#555>/);
assert.match(text(await two2("starboard", "remove", { channel: "555" })), /every public channel/);
assert.match(text(await two2("starboard", "disable")), /off/);
env.FAST_MS = "0";
delete env.OWNER_ID;

// rating: anyone can, shown out of 5, feedback goes to the owner
// the basic command list: private for slash, behind an owner-only button for b!
const nobody = { user: "123456789012345701", roles: [], permissions: "0" };
const basics = await cmdRun("commands", [], nobody);
assert.equal(basics.data.flags, 64);
assert.equal(basics.data.embeds[0].color, 0x0384fc);
assert.match(basics.data.embeds[0].description, /\/membercount[\s\S]*everyone\.[\s\S]*bluzor\.dev\/bot\/commands/);
for (const word of ["cmds", "commands"]) {
  const before = sentOut.length;
  await runPrefix(env, { id: "typed1", guild_id: "g", channel_id: "p", content: `b!${word}`, author: { id: "me" }, member: { roles: ["mod"] }, mentions: [] });
  assert.match(JSON.stringify(sentOut.slice(before).at(-1)!.payload), /cmds:show/);
}
const pressCmds = (user: string) => interact(3, { custom_id: "cmds:show", component_type: 2 }, { ...nobody, user, message: { referenced_message: { author: { id: "123456789012345701" } } } });
assert.match((await pressCmds("123456789012345701")).data.embeds[0].title, /Basic Commands/);
assert.match(JSON.stringify(await pressCmds("123456789012345702")), /Only the person/);
assert.match(text(await cmdRun("levelrole", [{ name: "list", options: [] }], nobody)), /Level|level roles/);

delete env.FAST_MS;
env.OWNER_ID = "boss";
const anyone = { user: "123456789012345700", roles: [], permissions: "0" };
const ratingForm = await cmdRun("rate", [], anyone);
assert.equal(ratingForm.type, 9);
assert.equal(ratingForm.data.components[0].component.options.length, 5);
const rate = (score: string, who = anyone) => interact(5, { custom_id: "rate:save", components: [{ type: 18, component: { custom_id: "score", value: score } }, { type: 18, component: { custom_id: "feedback", value: "love it" } }] }, who);
assert.match(text(await rate("6")), /from 1 to 5/);
assert.match(text(await rate("5")), /5\.0\/5\.0/);
assert.match(text(await rate("1")), /change it <t:/);
assert.match(read(sentOut.findLast((m) => m.path === "/channels/dm/messages")!.payload), /love it/);
assert.deepEqual(sent.findLast((m: any) => m.op === 3)?.d.activities, [{ type: 4, name: "Custom Status", state: "⭐| 5.0" }]);
env.TIP_CHANCE = "1";
await cmdRun("leaderboard", [], anyone);
await cmdRun("modstats", [{ name: "user", value: "123456789012345700" }]);
env.TIP_CHANCE = "0";
await worker.fetch(new Request("https://b/register"), env, {} as any);
assert.ok(sentOut.some((m) => m.path === "/applications/@me" && m.payload.description === "🌐 https://bluzor.dev/"));
// staff panels answer only the person who ran the command; public buttons answer everyone
const theirs = { interaction_metadata: { user: { id: "someone" } } };
const press = (custom_id: string, message: any) => interact(3, { custom_id }, { permissions: "8", message });
for (const id of ["em:title:x", "rm:settings:x", "ae:open:x", "hist:daily:0", "warns:1:0"]) assert.match(text(await press(id, { id: "m", ...theirs })), /Only the person who ran/);
assert.match(text(await press("warns:1:0", { id: "m", referenced_message: { author: { id: "someone" } } })), /Only the person who ran/);
assert.doesNotMatch(JSON.stringify(await press("lb:0", { id: "m", ...theirs })), /Only the person who ran/);
// blacklists: giveaways, XP and applications, by member, role or channel
env.OWNER_ID = "me";
const bl = (action: string, o: Record<string, any>, who = {}) => cmdRun("blacklist", [{ name: action, options: opts(o) }], who);
assert.match(text(await bl("add", { area: "leveling", user: "x" }, { user: "other", permissions: "0" })), /Manage Server/);
const talker = "123456789012345691";
const xpOf = () => (own.prepare("SELECT xp FROM xp WHERE guild_id='g' AND user_id=?").get(talker) as any)?.xp;
await bot.configure("g", { enabled: true });
const talk = () => gw({ op: 0, s: 30, t: "MESSAGE_CREATE", d: { id: "9", guild_id: "g", channel_id: "c", type: 0, content: "hello", author: { id: talker }, member: { roles: ["low"] }, mentions: [] } });
for (const target of [{ channel: "c" }, { role: "low" }, { user: talker }]) {
  assert.match(text(await bl("add", { area: "leveling", ...target })), /is blacklisted/);
  await talk();
  assert.equal(xpOf(), undefined);
  assert.match(text(await bl("remove", { area: "leveling", ...target })), /off the leveling blacklist/);
}
await talk();
assert.ok(xpOf() >= 15);
assert.match(await say("b!blacklist add applications <#123456789012345692>"), /nobody can apply from there/);
assert.match(await say("b!blacklist list"), /Applications\*\*\n<#123456789012345692>/);
assert.match(await say("b!blacklist add nothing <#123456789012345692>"), /b!blacklist add/);
await bl("add", { area: "applications", role: "low" });
assert.match(text(await click("ap:menu:jobs", { values: ["staff"] }, { user: "newbie", roles: ["low"], permissions: "0" })), /not allowed to apply/);
await bl("remove", { area: "applications", role: "low" });
assert.match(text(await bl("add", { area: "giveaways", role: "g" })), /@everyone/);
// XP boosts: the biggest one that applies counts
const booster = "123456789012345693";
const boostXp = (now: number, channel: string, roles: string[]) => { xp.addMessage(storage.sql, "g", booster, channel, now, 0, roles); return (own.prepare("SELECT xp FROM xp WHERE guild_id='g' AND user_id=?").get(booster) as any).xp; };
const boost = (action: string, o: Record<string, any> = {}) => cmdRun("levels", [{ name: "boost", options: [{ name: action, options: opts(o) }] }]);
assert.match(text(await boost("role", { role: "low", multiplier: "2" })), /2x/);
assert.equal(boostXp(1e12, "c", ["low"]), 30);
assert.match(await say("b!levels boost channel <#123456789012345692> 3"), /3x/);
assert.equal(boostXp(2e12, "123456789012345692", ["low"]), 75); // 3x, not 6x
assert.match(text(await boost("list")), /<@&low>: 2x[\s\S]*<#123456789012345692>: 3x/);
assert.match(text(await boost("role", { role: "low", multiplier: "1" })), /no longer/);
assert.equal(boostXp(3e12, "c", ["low"]), 90);
delete env.OWNER_ID;

// web dashboard: sign in, only manageable servers, forms need the token
env.DISCORD_CLIENT_SECRET = "s";
env.DASHBOARD_URL = "https://bluzor.dev/bot/dashboard";
const dash = async (path: string, { cookie = "", body, direct = false }: { cookie?: string; body?: string; direct?: boolean } = {}) => {
  const res = await worker.fetch(new Request(`https://w${path}`, { method: body === undefined ? "GET" : "POST", body, headers: { ...(!direct && { "x-dashboard-proxy": "1" }), cookie, ...(body !== undefined && { "content-type": "application/x-www-form-urlencoded" }) } }), env, {} as any);
  return { status: res.status, to: res.headers.get("location") ?? "", cookies: res.headers.get("set-cookie") ?? "", html: await res.text() };
};
assert.equal((await dash("/bot/dashboard", { direct: true })).to, env.DASHBOARD_URL);
assert.match((await dash("/bot/dashboard")).html, /Sign in with Discord/);
const login = await dash("/bot/dashboard/login");
const state = new URL(login.to).searchParams.get("state")!;
assert.equal((await dash(`/bot/dashboard/callback?code=c&state=${state}`)).status, 400); // no state cookie
const signed = await dash(`/bot/dashboard/callback?code=c&state=${state}`, { cookie: `bd_state=${state}` });
const session = signed.cookies.match(/bd_session=[0-9a-f]+/)![0];
const listed = await dash("/bot/dashboard", { cookie: session });
assert.match(listed.html, /icons\/900000000000000001\/abc\.png[\s\S]*Mine/);
assert.doesNotMatch(listed.html, /Member only|dash<user>/);
const settingsPath = "/bot/dashboard/server/900000000000000001";
const grid = (await dash(settingsPath, { cookie: session })).html;
assert.match(grid, /Leveling[\s\S]*Moderation[\s\S]*Welcome[\s\S]*Appearance[\s\S]*Set up in Discord/);
const csrf = grid.match(/name="csrf" value="(\w+)"/)![1];
const saveTab = async (section: string, fields: string) => (await dash(`${settingsPath}/${section}`, { cookie: session, body: `csrf=${csrf}&${fields}` })).status;
assert.equal((await dash(`${settingsPath}/leveling`, { cookie: session, body: "csrf=bad" })).status, 403);
assert.equal(await saveTab("leveling", "leveling=on&channel=555"), 303);
assert.equal(await saveTab("moderation", "channel=999&warn_days=7"), 303);
assert.equal(await saveTab("welcome", "channel=555&message=Hi+%7Buser%7D"), 303);
assert.equal(await saveTab("look", "color=%23ff0000"), 303);
assert.equal(await saveTab("look", "color=red"), 400);
assert.match((await dash(`${settingsPath}/leveling?saved=1`, { cookie: session })).html, /Saved[\s\S]*checked[\s\S]*value="555" selected/);
assert.match((await dash(`${settingsPath}/welcome`, { cookie: session })).html, /value="555" selected[\s\S]*Hi \{user\}/);
assert.match((await dash(`${settingsPath}/moderation`, { cookie: session })).html, /value="7"/);
assert.match((await dash(`${settingsPath}/look`, { cookie: session })).html, /#ff0000/);
assert.equal(d1.prepare("SELECT log_channel_id FROM mod_config WHERE guild_id='900000000000000001'").get()!.log_channel_id, null); // a channel from elsewhere is refused
// switches
assert.equal(await saveTab("toggle", "module=welcome&state=off"), 303);
assert.equal(d1.prepare("SELECT channel_id FROM greetings WHERE guild_id='900000000000000001' AND kind='greet'").get()!.channel_id, null);
assert.equal(await saveTab("toggle", "module=roles&state=off"), 303);
assert.match((await dash(settingsPath, { cookie: session })).html, /Turn Role management on/);
const { isOff } = await import("../src/modules.ts");
assert.equal(await isOff(env, "900000000000000001", "addrole"), true);
assert.equal(await isOff(env, "900000000000000001", "ban"), false);
d1.prepare("INSERT INTO disabled_modules VALUES ('g', 'Moderation')").run();
assert.match(text(await cmdRun("ban", [])), /switched off/);
d1.prepare("DELETE FROM disabled_modules").run();
// module pages: giveaways, roles, autoresponder, honeypot, appearance
const G = "900000000000000001";
const tab = async (section: string) => (await dash(`${settingsPath}/${section}`, { cookie: session })).html;
for (const section of ["giveaways", "roles", "autoresponder", "honeypot", "look"]) assert.match(await tab(section), /modules<\/a>/, section);
assert.equal(await saveTab("giveaways", "action=add-host&role=800000000000000001"), 303);
assert.match(await tab("giveaways"), /@Member[\s\S]*Can run giveaways/);
assert.equal(await saveTab("giveaways", "action=save&name=nitro&prize=Nitro&winners=2&duration=1d&winner_role=800000000000000002"), 400); // admin role
assert.equal(await saveTab("giveaways", "action=save&name=nitro&prize=Nitro&winners=2&duration=1d&winner_role=800000000000000001&dm_winner=on"), 303);
assert.match(await tab("giveaways"), /Nitro · 2 winners/);
assert.equal(await saveTab("roles", "action=add-auto&role=800000000000000002"), 400);
assert.equal(await saveTab("roles", "action=add-auto&role=800000000000000001"), 303);
const { giveJoinRoles } = await import("../src/autorole.ts");
await giveJoinRoles(env, G, "42");
assert.ok(calls.includes(`PUT /guilds/${G}/members/42/roles/800000000000000001`));
assert.equal(await saveTab("roles", "action=new-menu&name=colors"), 303);
assert.equal(await saveTab("roles/colors", "action=save&title=Colours&color=%2300ff00&mode=one&role=800000000000000001&role=800000000000000002"), 303);
const savedMenu = JSON.parse(d1.prepare("SELECT data FROM embeds WHERE guild_id=? AND name='colors'").get(G)!.data as string);
assert.deepEqual(savedMenu.menu.roles.map((r: any) => r.id), ["800000000000000001"]); // the admin role is never offered
assert.equal(savedMenu.menu.one, true);
assert.equal(await saveTab("roles/colors", "action=save&title=Colours&role=800000000000000001&label_800000000000000001=Green&emoji_800000000000000001=%F0%9F%9F%A2"), 303);
assert.match(await tab("roles/colors"), /value="Green"/);
assert.equal(await saveTab("roles/colors", "action=send&channel=555"), 303);
assert.match(JSON.stringify(sentOut.findLast((m) => m.path === "/channels/555/messages")!.payload), /rr:colors/);
assert.equal(await saveTab("autoresponder", "action=save&trigger=Hello&response=Hi+there&mode=inside"), 303);
assert.match(await tab("autoresponder"), /hello[\s\S]*Hi there/);
assert.equal(await saveTab("autoresponder", "action=delete&trigger=hello"), 303);
assert.match(await tab("autoresponder"), /No autoresponders yet/);
assert.equal(await saveTab("honeypot", "action=save&channel=999&trap_action=ban"), 400);
const trapStatus = await saveTab("honeypot", "action=save&channel=555&trap_action=ban&options=dm");
assert.equal(trapStatus, 303, await tab("honeypot"));
assert.match(await tab("honeypot"), /# general[\s\S]*Bans · caught 0/);
assert.equal(await saveTab("toggle", "module=honeypot&state=off"), 303);
assert.equal(await saveTab("honeypot", "action=delete&channel=555"), 303);
assert.match(await tab("honeypot"), /No honeypots yet/);
const upload = async (bytes: number[]) => {
  const form = new FormData();
  for (const [k, v] of Object.entries({ csrf, nick: "Helper", color: "" })) form.append(k, v);
  form.append("avatar", new Blob([new Uint8Array(bytes)]), "a.png");
  return (await worker.fetch(new Request(`https://w${settingsPath}/look`, { method: "POST", body: form, headers: { "x-dashboard-proxy": "1", cookie: session } }), env, {} as any)).status;
};
assert.equal(await upload([1, 2, 3, 4]), 400);
assert.equal(await upload([0x89, 0x50, 0x4e, 0x47, 1]), 303);
const profile = sentOut.findLast((m) => m.path === `/guilds/${G}/members/@me`)!.payload;
assert.equal(profile.nick, "Helper");
assert.match(profile.avatar, /^data:image\/png;base64,iVBOR/);
assert.ok(!("banner" in profile));
// starting a saved template in Discord
d1.prepare("INSERT INTO gw_templates VALUES ('g', 'weekly', ?)").run(JSON.stringify({ prize: "Weekly prize", winners: 1, duration: 3600, channel_id: null, required_role: null, bypass_role: null, winner_role: null, daily: 0, server_tag: false, dm_winner: true, dm_host: false }));
assert.match(text(await gwRun("template", { name: "weekly" })), /Weekly prize/);
assert.match(text(await gwRun("template", { name: "nope" })), /no template/);
const G1 = "900000000000000001";
for (const area of ["leveling", "giveaways", "applications"]) {
  assert.equal(await saveTab(area, "action=block&block_role=800000000000000001&block_channel=555&block_member=Spammer"), 303);
  assert.deepEqual((await bot.blockList(G1, area as any)).map((b: any) => b.target), ["555", "800000000000000001", "700000000000000009"]);
  assert.match(await tab(area), /# general[\s\S]*@Member/);
  assert.equal(await saveTab(area, "action=unblock&target=555"), 303);
  assert.equal((await bot.blockList(G1, area as any)).length, 2);
}
assert.equal(await saveTab("leveling", "action=block&block_member=nobody"), 400);
assert.equal(await saveTab("giveaways", "action=block"), 400);
assert.equal(await saveTab("leveling", "action=boost-role&target=800000000000000001&multiplier=2"), 303);
assert.equal(await saveTab("leveling", "action=boost-channel&target=555&multiplier=1.5"), 303);
assert.equal(await saveTab("leveling", "action=boost-channel&target=999&multiplier=2"), 400);
assert.equal(await saveTab("leveling", "action=boost-role&target=800000000000000001&multiplier=99"), 400);
assert.match(await tab("leveling"), /XP boosts[\s\S]*@Member[\s\S]*2x XP[\s\S]*# general[\s\S]*1\.5x XP/);
assert.equal(await saveTab("leveling", "action=unboost&target=555"), 303);
assert.equal((await bot.boosts(G1)).length, 1);
assert.equal(await saveTab("logging", "message_delete=555&voice_join=555&role_create=999"), 303);
assert.deepEqual(await bot.logChannels(G1), { message_delete: "555", voice_join: "555" });
assert.match(await tab("logging"), /Server Settings|Message delete/);
assert.equal(await saveTab("logging", "all=555"), 303);
assert.equal(Object.keys(await bot.logChannels(G1)).length, 14);
// anti-raid: off until saved on the dashboard
assert.match(grid, /Anti-raid/);
assert.equal((await bot.raidConfig(G1)).enabled, false);
const raidForm = (extra: string) => `joins=3&seconds=10&days=0&minutes=5&pause=on&channel=555&ping=800000000000000001&${extra}`;
assert.equal(await saveTab("antiraid", raidForm("action=nuke&enabled=on")), 400);
assert.equal(await saveTab("antiraid", "joins=1&seconds=10&days=0&minutes=5&action=kick"), 400);
assert.equal(await saveTab("antiraid", raidForm("action=kick&enabled=on")), 400); // they lack Kick Members
assert.equal(await saveTab("antiraid", raidForm("action=ban&enabled=on")), 303);
assert.match(await tab("antiraid"), /Anti-raid is on[\s\S]*value="ban" selected/);
{
  const { watchJoin, runRaids, setRaidConfig } = await import("../src/antiraid.ts");
  const t0 = Date.now();
  assert.deepEqual(watchJoin(storage.sql, "other", "1000000000000000001", t0), { hold: false, work: false }); // off by default
  assert.equal(watchJoin(storage.sql, G1, "1000000000000000001", t0).hold, false);
  assert.equal(watchJoin(storage.sql, G1, "1000000000000000002", t0 + 11_000).hold, false);
  assert.equal(watchJoin(storage.sql, G1, "1000000000000000003", t0 + 12_000).hold, false); // the first fell outside the window
  assert.deepEqual(watchJoin(storage.sql, G1, "1000000000000000004", t0 + 13_000), { hold: true, work: true });
  assert.equal(watchJoin(storage.sql, G1, "1000000000000000005", t0 + 60_000).hold, true);
  const before = calls.length, said = sentOut.length;
  const next = await runRaids(env, storage.sql);
  assert.ok(next !== null && next > Date.now());
  assert.equal(calls.slice(before).filter((c) => c.startsWith(`PUT /guilds/${G1}/bans/`)).length, 4);
  assert.ok(calls.slice(before).includes(`PUT /guilds/${G1}/incident-actions`));
  const warned = sentOut.slice(said).find((m) => m.path === "/channels/555/messages")!.payload;
  assert.equal(warned.content, "<@&800000000000000001>");
  assert.match(warned.embeds[0].description, /Possible raid[\s\S]*Ban them/);
  storage.sql.exec("UPDATE raids SET until = ?", Date.now() - 1);
  const later = sentOut.length;
  assert.equal(await runRaids(env, storage.sql), null);
  assert.match(JSON.stringify(sentOut.slice(later)), /Raid mode is over[\s\S]*4 accounts/);
  // old accounts don't count when an age limit is set
  setRaidConfig(storage.sql, G1, { ...(await bot.raidConfig(G1)), days: 30 });
  for (const n of [1, 2, 3, 4]) assert.equal(watchJoin(storage.sql, G1, `10000000000000000${n}`, t0).hold, false);
}
assert.equal((await dash(`${settingsPath}/toggle`, { cookie: session, body: `csrf=${csrf}&module=antiraid&state=off` })).status, 303);
assert.equal((await bot.raidConfig(G1)).enabled, false);
// sticky roles and sticky messages
assert.equal(await saveTab("roles", "action=sticky&sticky=on"), 303);
assert.equal(await bot.stickyRoles(G1), true);
assert.match(await tab("roles"), /Sticky roles are on/);
{
  const st = await import("../src/sticky.ts");
  st.remember(storage.sql, "g", "u", ["r1"]); // off in this server, so nothing is kept
  assert.equal(storage.sql.exec("SELECT * FROM member_roles WHERE guild_id = 'g'").toArray().length, 0);
  st.switchRoles(storage.sql, "g", true);
  st.remember(storage.sql, "g", "u", ["low", "mod", "bot"]);
  const before = calls.length;
  await st.restoreRoles(env, storage.sql, "g", "u");
  assert.deepEqual(calls.slice(before).filter((c) => c.startsWith("PUT")), ["PUT /guilds/g/members/u/roles/low"]); // not the moderator role
  st.switchRoles(storage.sql, "g", false);
  assert.equal(storage.sql.exec("SELECT * FROM member_roles WHERE guild_id = 'g'").toArray().length, 0);
}
assert.equal(await saveTab("roles", "action=sticky"), 303);
assert.equal(await bot.stickyRoles(G1), false);
assert.equal(await saveTab("sticky", "channel=999&message=Rules"), 400);
assert.equal(await saveTab("sticky", "channel=555&message=Read+the+rules"), 303);
assert.match(await tab("sticky"), /# general[\s\S]*Read the rules/);
{
  const st = await import("../src/sticky.ts");
  let from = sentOut.length;
  assert.equal(await st.runStickies(env, storage.sql), null);
  assert.match(JSON.stringify(sentOut.slice(from)), /Read the rules/);
  assert.ok(st.bump(storage.sql, "555")! > Date.now());
  assert.equal(st.bump(storage.sql, "555"), null); // already due
  storage.sql.exec("UPDATE stickies SET due = 1");
  const before = calls.length;
  await st.runStickies(env, storage.sql);
  assert.deepEqual(calls.slice(before), ["DELETE /channels/555/messages/msg1", "POST /channels/555/messages"]);
}
assert.equal(await saveTab("sticky", "action=remove&channel=555"), 303);
assert.equal((await bot.stickies(G1)).length, 0);

// ban appeals: set up on the dashboard, answered on the web, decided in Discord
assert.equal(await saveTab("appeals", "enabled=on&channel=&questions=Why&days=30"), 400);
assert.equal(await saveTab("appeals", "enabled=on&channel=555&questions=&days=30"), 400);
dashRoles.splice(0, dashRoles.length, "boss");
assert.equal(await saveTab("appeals", "enabled=on&channel=555&questions=Why+unban%3F&days=30&intro=Be+honest"), 303);
assert.match(await tab("appeals"), /bluzor\.dev\/bot\/appeal\/900000000000000001/);
const appealPath = `/bot/appeal/${G1}`;
assert.match((await dash(appealPath)).html, /Sign in with Discord[\s\S]*/);
const again = await dash(`/bot/dashboard/login?next=${G1}`);
assert.match(again.cookies, new RegExp(`bd_next=${G1}`));
const state2 = new URL(again.to).searchParams.get("state")!;
assert.equal((await dash(`/bot/dashboard/callback?code=c&state=${state2}`, { cookie: `bd_state=${state2}; bd_next=${G1}` })).to, `https://bluzor.dev${appealPath}`);
assert.match((await dash(appealPath, { cookie: session })).html, /Be honest[\s\S]*Why unban\?/);
assert.equal((await dash(appealPath, { cookie: session, body: "csrf=bad&q0=x" })).status, 403);
assert.equal((await dash(appealPath, { cookie: session, body: `csrf=${csrf}&q0=` })).status, 400);
let sentBefore = sentOut.length;
assert.equal((await dash(appealPath, { cookie: session, body: `csrf=${csrf}&q0=Sorry` })).status, 303);
const appealPost = sentOut.slice(sentBefore).find((m) => m.path === "/channels/555/messages")!.payload;
assert.match(JSON.stringify(appealPost), /Sorry[\s\S]*appeal:yes:/);
sentBefore = sentOut.length;
await dash(appealPath, { cookie: session, body: `csrf=${csrf}&q0=Again` });
assert.equal(sentOut.length, sentBefore); // one waiting appeal at a time
assert.match((await dash(appealPath, { cookie: session })).html, /waiting for the staff/);
const appealId = appealPost.components[0].components[0].custom_id.split(":")[2];
d1.prepare("UPDATE appeals SET guild_id = 'g' WHERE id = ?").run(appealId);
assert.match(text(await interact(3, { custom_id: `appeal:yes:${appealId}` }, { permissions: "0" })), /Ban Members/);
assert.equal((await interact(3, { custom_id: `appeal:no:${appealId}` }, { permissions: "4" })).type, 9);
const callsBefore = calls.length;
const accepted = await interact(3, { custom_id: `appeal:yes:${appealId}` }, { permissions: "4" });
assert.equal(accepted.type, 7);
assert.match(JSON.stringify(accepted.data), /Accepted and unbanned/);
assert.ok(calls.slice(callsBefore).includes("DELETE /guilds/g/bans/700000000000000001"));
assert.match(text(await interact(3, { custom_id: `appeal:yes:${appealId}` }, { permissions: "4" })), /already been decided/);

// staff notes
const about = "123456789012345678";
const noteStaff = { permissions: String(1n << 40n) };
const noteRun = (name: string, o: any, who: any = noteStaff) => interact(2, { name, options: opts(o) }, who);
assert.match(text(await noteRun("note", { user: about, text: "x" }, { permissions: "0" })), /permission/);
for (let n = 1; n <= 7; n++) assert.equal((await noteRun("note", { user: about, text: `note number ${n}` })).data.flags, 64);
const page1 = JSON.stringify((await noteRun("notes", { user: about })).data);
assert.match(page1, /7 notes · page 1 of 2[\s\S]*note number 7[\s\S]*note number 3/);
assert.doesNotMatch(page1, /note number 2/);
const page2 = await interact(3, { custom_id: `notes:page:${about}:1` }, noteStaff);
assert.match(JSON.stringify(page2.data), /note number 2[\s\S]*note number 1/);
const removal = JSON.stringify(page2.data).match(/notes:del:\d+:\d+:1/)![0];
assert.match(JSON.stringify((await interact(3, { custom_id: removal }, noteStaff)).data), /6 notes/);
assert.match(text(await interact(3, { custom_id: `notes:page:${about}:0` }, { permissions: "0" })), /permission/);
for (const typed of [`b!note <@${about}> seen in voice chat`, `b!notes <@${about}>`]) {
  const before = sentOut.length;
  await runPrefix(env, { id: "typed3", guild_id: "g", channel_id: "p", content: typed, author: { id: "me" }, member: { roles: ["mod"] }, mentions: [] });
  const out = JSON.stringify(sentOut.slice(before));
  assert.match(out, typed.startsWith("b!notes") ? /notes:open/ : /Note saved/);
  assert.doesNotMatch(out, /seen in voice chat|note number/); // nothing private in the channel
}
assert.match(JSON.stringify((await interact(3, { custom_id: `notes:open:${about}` }, noteStaff)).data), /seen in voice chat/);

dashRoles.length = 0; // lost the role
assert.equal(await saveTab("leveling", "leveling=on"), 403);
assert.equal((await dash("/bot/dashboard/server/900000000000000002", { cookie: session })).status, 403);
assert.equal((await dash("/bot/dashboard/logout", { cookie: session, body: `csrf=${csrf}` })).status, 303);
assert.match((await dash("/bot/dashboard", { cookie: session })).html, /Sign in with Discord/);
const helpHtml = await (await worker.fetch(new Request("https://b/help"), env, {} as any)).text();
assert.match(helpHtml, /\/rate<\/b>[\s\S]*/);
assert.match(helpHtml, /\/xp set level &lt;user&gt; &lt;level&gt;/);
for (const tipped of [body({ kind: "bare", text: "hi", tip: true }).content, JSON.stringify(layout({ kind: "plain", text: "x", tip: true })), JSON.stringify(embeds({ kind: "success", text: "x", tip: true }))]) assert.match(tipped, /\/rate/);
assert.doesNotMatch(JSON.stringify(embeds({ kind: "success", text: "x" })), /\/rate/);
delete env.OWNER_ID;
env.FAST_MS = "0";

// case lookup, role creation and image links
const caseId = d1.prepare("SELECT id FROM cases WHERE action='ban' ORDER BY rowid DESC").get()?.id as string | undefined
  ?? (await run("ban", u("victim"))).match(/Case: (\w{8})/)![1];
const view = (id: string, who = {}) => interact(2, { name: "view", options: [{ name: "case", options: opts({ case_id: id }) }] }, who);
assert.match(text(await view(caseId, { permissions: "0" })), /permission/);
await view(caseId);
assert.match(read(sentOut.at(-1).payload), new RegExp(`Case ${caseId}[\\s\\S]*Action:\\*\\* Ban[\\s\\S]*Reason`));
assert.match(await say("b!view case nothing"), /no case nothing/);
assert.match(await say("b!createrole Cool Kids #ff0000"), /permission/);
env.OWNER_ID = "me";
assert.match(await say("b!createrole Cool Kids #ff0000"), /Created/);
delete env.OWNER_ID;
const createdRole = sentOut.findLast((m) => m.path === "/guilds/g/roles")!.payload;
assert.deepEqual([createdRole.name, createdRole.color, createdRole.permissions], ["Cool Kids", 0xff0000, "0"]);
assert.match(await run("createrole", [{ name: "name", value: "x" }, { name: "color", value: "red" }]), /colour/);
assert.match(await run("deleterole", [{ name: "role", value: "22222222222222222" }], "0"), /permission/);
assert.match(await run("deleterole", [{ name: "role", value: "bot" }]), /above your highest/);
assert.match(await run("deleterole", [{ name: "role", value: "22222222222222222" }]), /Deleted the role/);
assert.ok(calls.includes("DELETE /guilds/g/roles/22222222222222222"));
const picture = (content_type: string) => ({ name: "imagelink", options: opts({ file: "f" }), resolved: { attachments: { f: { url: "https://cdn.discordapp.com/ephemeral/x", content_type, size: 100 } } } });
assert.match(text(await interact(2, picture("text/plain"))), /PNG, JPG/);
assert.match(text(await interact(2, picture("image/png"), { permissions: "0" })), /Attach Files/);
await interact(2, picture("image/png"));
await new Promise((r) => setTimeout(r, 100));
assert.match(sentOut.at(-1).payload.content, /copy the link[\s\S]*attachments\/1\/2\/image\.png/);
assert.match(await say("b!imagelink"), /attach your image/);

// b! giveaways and gifs
assert.match(await say("b!gw create 1h 2 Two words"), /permission or a giveaway host role/);
assert.match(text(await interact(2, { name: "gw", options: [{ name: "host", options: [{ name: "role", options: opts({ role: "mod" }) }] }] })), /can now host/);
assert.match(await say("b!gw create 1h 2 Two words"), /Two words/);
assert.match(await say("b!gw"), /b!gw create/);
assert.match(await say("b!gw blacklists"), /Nothing is blacklisted/);
assert.doesNotMatch(text(await interact(2, { name: "gif" }, { permissions: "0" })), /Only moderators/);
await interact(2, { name: "gif" });
await new Promise((r) => setTimeout(r, 800));
assert.match(JSON.stringify(sentOut.at(-1).payload), /cataas/);

// server logs
const logged = async (t: string, d: any) => {
  const before = sentOut.length;
  await gw({ op: 0, s: 40, t, d });
  await bot.alarm();
  return sentOut.slice(before).filter((m) => m.path.startsWith("/channels/log-"));
};
const describe = (posts: any[]) => posts.flatMap((m) => m.payload.embeds.map((e: any) => `${m.path.split("/")[2]} | ${e.title} | ${e.description}`)).join("\n");
bot.setLogChannels("g", {
  message_delete: "log-msg", message_edit: "log-msg", image_delete: "log-img", role_add: "log-role", role_remove: "log-role",
  role_create: "log-role", role_update: "log-role", role_delete: "log-role", channel_create: "log-ch", channel_delete: "log-ch",
  voice_join: "log-vc", voice_leave: "log-vc", voice_move: "log-vc",
});
const logMsg = { id: "lm1", guild_id: "g", channel_id: "c", type: 0, content: "secret *plan*", author: { id: "w1", username: "writer" }, attachments: [{ url: "https://cdn.discordapp.com/a/cat.png", filename: "cat.png", content_type: "image/png", size: 10 }] };
assert.equal((await logged("MESSAGE_CREATE", logMsg)).length, 0);
assert.match(describe(await logged("MESSAGE_UPDATE", { id: "lm1", guild_id: "g", content: "new plan", edited_timestamp: "x", attachments: logMsg.attachments })), /log-msg \| Message edited[\s\S]*secret[\s\S]*new plan/);
const gone = await logged("MESSAGE_DELETE", { id: "lm1", guild_id: "g", channel_id: "c" });
assert.match(describe(gone), /log-img \| Image deleted/);
assert.match(describe(gone), /log-msg \| Message deleted[\s\S]*new plan/);
assert.ok(gone.find((m) => m.path.includes("log-img"))!.file);
assert.equal((await logged("MESSAGE_DELETE", { id: "never-seen", guild_id: "g", channel_id: "c" })).length, 0);
await logged("MESSAGE_CREATE", { ...logMsg, id: "lm2", attachments: [] });
assert.match(describe(await logged("MESSAGE_DELETE_BULK", { ids: ["lm2", "x"], guild_id: "g", channel_id: "c" })), /bulk deleted[\s\S]*\*\*2\*\* messages[\s\S]*writer/);
const audit = (action_type: number, changes: any[] = []) => logged("GUILD_AUDIT_LOG_ENTRY_CREATE", { guild_id: "g", action_type, user_id: "mod1", target_id: "t1", changes });
assert.match(describe(await audit(25, [{ key: "$add", new_value: [{ id: "r1" }] }, { key: "$remove", new_value: [{ id: "r2" }] }])), /Role given[\s\S]*<@&r1>[\s\S]*<@mod1>[\s\S]*Role removed[\s\S]*<@&r2>/);
assert.match(describe(await audit(30, [{ key: "name", new_value: "Fresh" }])), /Role created[\s\S]*Fresh/);
assert.match(describe(await audit(31, [{ key: "permissions", old_value: "0", new_value: "8" }, { key: "name", old_value: "a", new_value: "b" }])), /Permissions added:\*\* Administrator[\s\S]*a → b/);
assert.match(describe(await audit(32, [{ key: "name", old_value: "Old" }])), /Role deleted[\s\S]*Old/);
assert.match(describe(await audit(10, [{ key: "name", new_value: "chat" }, { key: "type", new_value: 0 }])), /log-ch \| Channel created[\s\S]*Text/);
assert.match(describe(await audit(12, [{ key: "name", old_value: "bye" }, { key: "type", old_value: 2 }])), /Channel deleted[\s\S]*bye[\s\S]*Voice/);
const voice = (channel_id: string | null) => logged("VOICE_STATE_UPDATE", { guild_id: "g", user_id: "w1", channel_id });
assert.match(describe(await voice("v1")), /Joined voice[\s\S]*<#v1>/);
assert.equal((await voice("v1")).length, 0); // muting and the like
assert.match(describe(await voice("v2")), /<#v1> to <#v2>/);
assert.match(describe(await voice(null)), /Left voice[\s\S]*<#v2>/);
await logged("GUILD_CREATE", { id: "g", voice_states: [{ user_id: "w1", channel_id: "v3" }] });
assert.match(describe(await voice(null)), /Left voice[\s\S]*<#v3>/);
bot.setLogChannels("g", {});
assert.equal((await audit(30)).length, 0);

socket.listeners.close({ code: 4014 });
await new Promise((r) => setImmediate(r));
await bot.alarm();
await gw({ op: 10, d: { heartbeat_interval: 1_000_000 } });
assert.deepEqual([sent.at(-1).op, sent.at(-1).d.intents], [2, 1 | 4 | 128 | 512 | 1024 | 32768]);
await gw({ op: 0, s: 1, t: "READY", d: { session_id: "S", resume_gateway_url: "wss://gateway.discord.gg" } });
socket.listeners.close({ code: 1006 });
await new Promise((r) => setImmediate(r));
await bot.alarm();
await gw({ op: 10, d: { heartbeat_interval: 1_000_000 } });
assert.equal(sent.at(-1).op, 6); // resumes instead of starting over
// userinfo and avatar
const who = "123456789012345678";
const card = async (name: string, permissions = "0") => {
  const before = sentOut.length;
  const answer = await interact(2, { name, options: [{ name: "user", value: who }] }, { permissions });
  return JSON.stringify([answer, ...sentOut.slice(before)]);
};
assert.match(await card("userinfo"), /Account created[\s\S]*ID: 123456789012345678/);
assert.doesNotMatch(await card("userinfo"), /ui:record/);
assert.match(await card("userinfo", String(1n << 40n)), new RegExp(`ui:record:${who}`));
assert.match(await card("avatar"), /avatar[\s\S]*cdn\.discordapp\.com\/embed\/avatars/);
assert.match(text(await interact(3, { custom_id: `ui:record:${who}` }, { permissions: "0" })), /Only moderators/);
const record = await interact(3, { custom_id: `ui:record:${who}` }, { permissions: String(1n << 40n) });
assert.equal(record.data.flags, 64);
assert.match(text(record), /Active warnings: \*\*0/);
{
  const before = sentOut.length;
  await runPrefix(env, { id: "typed2", guild_id: "g", channel_id: "p", content: `b!userinfo <@${who}>`, author: { id: "me" }, member: { roles: ["mod"] }, mentions: [] });
  assert.match(JSON.stringify(sentOut.slice(before)), /Account created/);
}

// lockdown
{
  const ld = await import("../src/lockdown.ts");
  const all = String((1n << 10n) | (1n << 11n));
  const channels = [
    { id: "open", type: 0 }, { id: "hidden", type: 0, permission_overwrites: [{ id: "g", allow: "0", deny: String(1n << 10n) }] },
    { id: "gated", type: 0, permission_overwrites: [{ id: "g", allow: "0", deny: String(1n << 10n) }, { id: "member", allow: all, deny: "0" }] },
    { id: "category", type: 4 },
  ];
  const roles = [{ id: "g", permissions: all }, { id: "member", permissions: "0" }];
  assert.deepEqual(ld.targets("g", channels, roles).map((t) => t.channel), ["open"]);
  assert.deepEqual(ld.targets("g", channels, roles, "member").map((t) => `${t.channel}:${t.role}`), ["open:g", "open:member", "gated:member"]);
  assert.match(text(await interact(2, { name: "lockdown", options: [{ name: "end", type: 1, options: [] }] }, { permissions: "16" })), /Only administrators/);
  const list = ld.targets("g", channels, roles);
  assert.equal(ld.startLockdown(storage.sql, "g", "report", list), "ok");
  assert.equal(ld.startLockdown(storage.sql, "g", "report", list), "already");
  let from = sentOut.length;
  assert.equal(await ld.runLockdowns(env, storage.sql), false);
  const locked = sentOut.slice(from).find((m) => m.path === "/channels/open/permissions/g")!.payload;
  assert.equal(BigInt(locked.deny) & (1n << 11n), 1n << 11n);
  assert.equal(ld.endLockdown(storage.sql, "g", "report"), "ok");
  from = sentOut.length;
  await ld.runLockdowns(env, storage.sql);
  assert.match(JSON.stringify(sentOut.slice(from)), /Lockdown ended/);
  assert.equal(ld.endLockdown(storage.sql, "g", "report"), "none");
}

// reminders
const { parseWait, runReminders } = await import("../src/remind.ts");
assert.deepEqual(["10m", "in 2 hours and 30 minutes", "1 week", "30s", "soon", "2y"].map(parseWait), [600, 9000, 604800, null, null, null]);
const remindBox = await interact(2, { name: "remind" });
assert.equal(remindBox.data.custom_id, "remind:save");
const fill = (values: Record<string, string>) => Object.entries(values).map(([custom_id, value]) => ({ component: { custom_id, value } }));
assert.match(text(await interact(5, { custom_id: "remind:save", components: fill({ when: "soon", name: "x" }) })), /Write the time/);
const set = await interact(5, { custom_id: "remind:save", components: fill({ when: "1m", name: "tea `now`" }) });
assert.equal(set.data.flags, 64);
assert.match(text(set), /tea 'now'/);
storage.sql.exec("UPDATE reminders SET due = due - 120");
let from = sentOut.length;
assert.equal(await runReminders(env, storage.sql), null);
const dmed = sentOut.slice(from).find((m) => m.path === "/channels/dm/messages")!.payload;
assert.equal(dmed.content, "<@me>");
assert.match(dmed.embeds[0].description, /Your reminder `tea 'now'` is activated\. You set me to remind it for you at <t:\d+:f>/);

// /reminders
const reminderList = await interact(2, { name: "reminders" });
assert.match(JSON.stringify(reminderList.data), /Active \(0\/5\)[\s\S]*Ended in the last 24 hours[\s\S]*tea 'now'/);
assert.equal(reminderList.data.flags, 32768 | 64);
for (let n = 0; n < 5; n++) await interact(5, { custom_id: "remind:save", components: fill({ when: `${n + 1}h`, name: `job${n}` }) });
assert.match(text(await interact(5, { custom_id: "remind:save", components: fill({ when: "9h", name: "sixth" }) })), /already have 5/);
const full = await interact(2, { name: "reminders" });
assert.match(JSON.stringify(full.data), /Active \(5\/5\)[\s\S]*job4/);
const button = JSON.stringify(full.data).match(/rem:del:\d+/)![0];
assert.match(JSON.stringify(await interact(3, { custom_id: button }, { user: "other" })), /Active \(0\/5\)/);
const removed = await interact(3, { custom_id: button });
assert.equal(removed.type, 7);
assert.match(JSON.stringify(removed.data), /Active \(4\/5\)/);
assert.doesNotMatch(JSON.stringify(removed.data), /job0/);

// afk
const { watchAfk, runNotices } = await import("../src/afk.ts");
assert.match(text(await interact(2, { name: "afk", options: [{ name: "reason", value: "sleeping" }] }, { user: "sleepy" })), /You're now AFK for: `sleeping`/);
assert.match(text(await interact(2, { name: "afk" }, { user: "sleepy" })), /already AFK/);
const heard = new Map<string, number>();
const said = (id: string, extra: any = {}) => watchAfk(storage.sql, { id: "m1", guild_id: "g", channel_id: "c", content: "hey", author: { id, username: id, avatar: null }, ...extra }, heard);
assert.equal(said("sleepy", { content: "b!afk" }), false);
assert.equal(said("friend", { mentions: [{ id: "sleepy", username: "sleepy" }] }), true);
assert.equal(said("friend", { referenced_message: { author: { id: "sleepy", username: "sleepy" } } }), false); // just announced here
from = sentOut.length;
await runNotices(env, storage.sql);
assert.match(JSON.stringify(sentOut.slice(from)), /`sleepy` has been AFK for `less than a minute`[\s\S]*afk:note:sleepy/);
const leave = () => interact(5, { custom_id: "afk:save:sleepy", components: fill({ text: "call me" }) }, { user: "friend" });
assert.equal((await interact(3, { custom_id: "afk:note:sleepy" }, { user: "friend" })).data.custom_id, "afk:save:sleepy");
assert.match(text(await leave()), /Saved/);
assert.equal(said("sleepy"), true);
from = sentOut.length;
await runNotices(env, storage.sql);
assert.match(JSON.stringify(sentOut.slice(from)), /Welcome back `sleepy`\. You've received `1` message while[\s\S]*friend|Welcome back `sleepy`[\s\S]*call me/);
assert.match(text(await leave()), /back now/);
assert.match(JSON.stringify(sentOut.slice(from)), /<@sleepy> You are no longer AFK\. Welcome back!/);
assert.match(text(await interact(2, { name: "unafk" }, { user: "sleepy" })), /not AFK/);
await interact(2, { name: "afk" }, { user: "sleepy" });
assert.equal(said("sleepy", { content: "b!unafk" }), false);
const woke = await interact(2, { name: "unafk" }, { user: "sleepy" });
assert.equal(woke.data.content, "<@sleepy> You are no longer AFK. Welcome back!");
assert.equal(woke.data.embeds, undefined);
// only these show up for members without permissions
const { commands: registered } = await import("../src/commands.ts");
assert.deepEqual(registered.filter((c) => !c.default_member_permissions).map((c) => c.name).sort(), [
  "afk", "avatar", "commands", "gif", "gw", "imagelink", "leaderboard", "levelrole", "membercount", "rank", "rate", "remind", "reminders", "serverinfo", "unafk", "unverify", "userinfo", "verify",
]);
writeFileSync("/tmp/rank.png", await bot.drawRank({ name: "bluzor.", avatar: "https://cdn.discordapp.com/a.png", level: 3, into: 173, need: 375, place: 7 }));
console.log("All checks passed");
process.exit(0);
