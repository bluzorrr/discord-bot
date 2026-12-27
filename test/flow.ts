import assert from "node:assert";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";

const sql = new DatabaseSync(":memory:");
sql.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
const DB = { prepare: (q: string) => { let a: any[] = []; const s = {
  bind: (...v: any[]) => ((a = v), s),
  first: async () => sql.prepare(q).get(...a) ?? null,
  run: async () => ({ meta: { changes: Number(sql.prepare(q).run(...a).changes) } }),
}; return s; } };

const calls: string[] = []; const edits: string[] = [];
globalThis.fetch = (async (url: string, init: any) => {
  const path = url.replace("https://discord.com/api/v10", "");
  calls.push(`${init.method} ${path}`);
  if (path.startsWith("/webhooks")) edits.push(JSON.parse(init.body).content);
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
assert.match((await setup(member("admin", [], "32"))).json.data.content, /saved/);
await click("ticket:open", member("u1"));
assert.match(edits.at(-1)!, /Ticket opened/);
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
