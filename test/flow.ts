import assert from "node:assert";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";

const sql = new DatabaseSync(":memory:");
sql.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
const DB = { prepare: (q: string) => { let a: any[] = []; const s = {
  bind: (...v: any[]) => ((a = v), s),
  first: async () => sql.prepare(q).get(...a) ?? null,
  all: async () => ({ results: sql.prepare(q).all(...a) }),
  run: async () => ({ meta: { changes: Number(sql.prepare(q).run(...a).changes) } }),
}; return s; } };

const calls: string[] = []; const edits: string[] = [];
const posted: any[] = [];
globalThis.fetch = (async (url: string, init: any) => {
  const path = url.replace("https://discord.com/api/v10", "");
  calls.push(`${init.method} ${path}`);
  if (path.startsWith("/webhooks")) edits.push(JSON.parse(init.body).content);
  if (path === "/guilds/g/roles" && init.method === "GET") return Response.json([{ id: "mod", permissions: "4", managed: false, mentionable: true }]);
  if (path === "/guilds/g/roles") return Response.json({ id: "oc", mentionable: true });
  if (path === "/channels/chan1/messages" || path === "/channels/chan9/messages") posted.push(JSON.parse(init.body));
  if (path === "/channels/chan9/messages") return Response.json({ id: "p1" });
  if (path === "/channels/chan9/messages/p1") posted.push(JSON.parse(init.body));
  if (path.endsWith("/channels") && init.method === "POST") return Response.json({ id: "chan1" });
  if (path.includes("messages?limit")) return Response.json([{ id: "1", timestamp: "t", author: { username: "u" }, content: "help" }]);
  return Response.json({});
}) as any;

const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
const hex = (b: ArrayBuffer) => Buffer.from(b).toString("hex");
const env: any = { DB, DISCORD_TOKEN: "x", DISCORD_APPLICATION_ID: "app", DISCORD_PUBLIC_KEY: hex(await crypto.subtle.exportKey("raw", pair.publicKey)) };

async function send(payload: any, bad = false) {
  const body = JSON.stringify(payload);
  const sig = hex(await crypto.subtle.sign("Ed25519", pair.privateKey, new TextEncoder().encode("1" + (bad ? "x" : body))));
  const pending: Promise<any>[] = [];
  const res = await worker.fetch(new Request("https://b/", { method: "POST", body, headers: { "x-signature-ed25519": sig, "x-signature-timestamp": "1" } }), env, { waitUntil: (p: any) => pending.push(p) } as any);
  await Promise.all(pending);
  return { status: res.status, json: res.status === 200 ? await res.json() as any : null };
}
const member = (id: string, roles: string[] = [], permissions = "0") => ({ user: { id, username: id }, roles, permissions });
const base = { token: "t", guild_id: "g", channel_id: "chan1" };
const click = (id: string, m: any) => send({ ...base, type: 3, member: m, data: { custom_id: id } });

assert.equal((await send({ type: 1 }, true)).status, 401);
assert.equal((await send({ type: 1 })).json.type, 1);
const setup = (m: any) => send({ ...base, type: 2, member: m, data: { name: "setup", options: [{ name: "tickets", options: [
  { name: "category", value: "cat" }, { name: "staff_role", value: "staff" }, { name: "log_channel", value: "log" }] }] } });
assert.match((await setup(member("pleb"))).json.data.content, /Manage Server/);
await setup(member("admin", [], "32"));
assert.match(edits.at(-1)!, /Saved/);
const cmd = (name: string, m: any, options: any[] = []) => send({ ...base, type: 2, member: m, data: { name, options } });
const admin = member("admin", [], "32"), staff = member("s", ["staff"]);
await send({ ...base, type: 2, member: admin, data: { name: "setup", options: [{ name: "tickets", options: [
  { name: "category", value: "cat" }, { name: "staff_role", value: "staff" }, { name: "log_channel", value: "log" }, { name: "oncall_role", value: "mod" }] }] } });
assert.match(edits.at(-1)!, /different on-call role/);
await cmd("panel", admin, [{ name: "color", value: "#ff8800" }, { name: "title", value: "Help" }, { name: "description", value: "a\\nb" }, { name: "channel", value: "chan9" }]);
assert.deepEqual([posted.at(-1).embeds[0].color, posted.at(-1).embeds[0].title, posted.at(-1).embeds[0].description], [0xff8800, "Help", "a\nb"]);
assert.match((await cmd("panel", admin, [{ name: "color", value: "nope" }])).json.data.content, /color like/);
const listed = (await cmd("panels", admin)).json.data;
assert.equal(listed.components[0].components[0].options[0].value, "p1");
assert.match((await cmd("panels", member("pleb"))).json.data.content, /Manage Server/);
const form = (await send({ ...base, type: 3, member: admin, data: { custom_id: "panels:pick", values: ["p1"] } })).json;
assert.equal(form.type, 9);
assert.equal(form.data.components.length, 5);
const submit = (custom_id: string, values: Record<string, string>, m: any = admin) => send({ ...base, type: 5, member: m, data: { custom_id,
  components: Object.entries(values).map(([k, value]) => ({ type: 18, component: { custom_id: k, value } })) } });
await submit("panel:edit:p1", { title: "New", description: "D", color: "red", button_label: "Go", footer: "" });
assert.equal(edits.at(-1), "Panel updated.");
assert.deepEqual([posted.at(-1).embeds[0].title, posted.at(-1).embeds[0].color, posted.at(-1).components[0].components[0].label], ["New", 0xed4245, "Go"]);
assert.match((await submit("panel:edit:p1", { title: "x", description: "y" }, member("pleb"))).json.data.content, /Manage Server/);
assert.equal((await send({ ...base, type: 3, member: admin, data: { custom_id: "panels:welcome" } })).json.data.components.length, 2);
assert.match((await submit("welcome:edit", { title: "Hi", description: "Tell us more" })).json.data.content, /saved/);
await click("ticket:open", member("u1"));
assert.match(edits.at(-1)!, /Ticket opened/);
assert.deepEqual([posted.at(-1).embeds[0].title, posted.at(-1).embeds[0].description], ["Hi", "Tell us more"]);
assert.deepEqual(posted.at(-1).allowed_mentions.roles, ["oc"]);
await cmd("oncall", staff, [{ name: "on" }]);
assert.ok(calls.includes("PUT /guilds/g/members/s/roles/oc"));
assert.match((await cmd("oncall", member("pleb"), [{ name: "on" }])).json.data.content, /Only staff/);
await cmd("add", staff, [{ name: "user", value: "f" }]);
assert.ok(calls.includes("PUT /channels/chan1/permissions/f"));
await cmd("remove", staff, [{ name: "user", value: "f" }]);
assert.ok(calls.includes("DELETE /channels/chan1/permissions/f"));
assert.match((await cmd("remove", staff, [{ name: "user", value: "u1" }])).json.data.content, /opened the ticket/);
assert.match((await cmd("add", member("u1"), [{ name: "user", value: "f" }])).json.data.content, /Only staff/);
await click("ticket:open", member("u1"));
assert.match(edits.at(-1)!, /already have/);
assert.match((await click("ticket:claim", member("u1"))).json.data.content, /Only staff/);
assert.match((await click("ticket:claim", member("s", ["staff"]))).json.data.content, /claimed this/);
assert.match((await click("ticket:claim", member("s2", ["staff"]))).json.data.content, /already claimed/);
assert.match((await click("ticket:close", member("stranger"))).json.data.content, /Only the opener/);
await click("ticket:close", member("u1"));
assert.equal(edits.at(-1), "Ticket closed.");
assert.ok(calls.indexOf("POST /channels/log/messages") < calls.indexOf("DELETE /channels/chan1"));
console.log("All checks passed");
