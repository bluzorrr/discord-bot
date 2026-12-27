import type { Gateway } from "./gateway.ts";

export interface Env {
  DB: D1Database;
  GATEWAY: DurableObjectNamespace<Gateway>;
  DISCORD_TOKEN: string;
  DISCORD_APPLICATION_ID: string;
  DISCORD_PUBLIC_KEY: string;
}

export interface Option { name: string; value?: any; options?: Option[] }
export interface Interaction {
  type: number;
  token: string;
  guild_id?: string;
  channel_id?: string;
  member?: { user: { id: string }; roles: string[]; permissions: string };
  data?: { name: string; options?: Option[] };
}

export const optionMap = (options: Option[] = []): Record<string, any> =>
  Object.fromEntries(options.map((o) => [o.name, o.value]));

const API = "https://discord.com/api/v10";

export async function api<T = any>(env: Env, method: string, path: string, body?: unknown, reason?: string): Promise<T> {
  const headers: Record<string, string> = { Authorization: `Bot ${env.DISCORD_TOKEN}` };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (reason) headers["X-Audit-Log-Reason"] = encodeURIComponent(reason).slice(0, 512);
  const res = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!res.ok) throw new Error(`Discord ${method} ${path}: ${res.status} ${await res.text()}`);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export const PERM = {
  KICK: 1n << 1n,
  BAN: 1n << 2n,
  MANAGE_CHANNELS: 1n << 4n,
  MANAGE_GUILD: 1n << 5n,
  SEND: 1n << 11n,
  MANAGE_MESSAGES: 1n << 13n,
  MODERATE: 1n << 40n,
};

// Roles with any of these must never be handed out automatically as level rewards.
export const DANGEROUS = [1n, 2n, 3n, 4n, 5n, 13n, 17n, 27n, 28n, 29n, 40n].reduce((all, bit) => all | (1n << bit), 0n);

export const has = (i: Interaction, perm: bigint) => (BigInt(i.member?.permissions ?? "0") & (perm | (1n << 3n))) !== 0n;

const message = (content: string, flags: number) => Response.json({ type: 4, data: { content, flags, allowed_mentions: { parse: [] } } });
export const reply = (content: string) => message(content, 64); // only the caller sees it
export const publicReply = (content: string) => message(content, 0);

/** Acknowledge now (Discord allows 3 seconds), then edit the reply when the work finishes. */
export function defer(env: Env, ctx: ExecutionContext, i: Interaction, work: () => Promise<string>): Response {
  ctx.waitUntil((async () => {
    let content: string;
    try {
      content = await work();
    } catch (err) {
      console.error(err);
      content = String(err).includes(": 403 ")
        ? "Discord refused that. Give my role the permission, and move it above the member's roles."
        : "Something went wrong. Please try again.";
    }
    await api(env, "PATCH", `/webhooks/${env.DISCORD_APPLICATION_ID}/${i.token}/messages/@original`, { content, allowed_mentions: { parse: [] } });
  })());
  return Response.json({ type: 5, data: { flags: 64 } });
}

const hex = (s: string) => new Uint8Array((s.match(/.{2}/g) ?? []).map((b) => parseInt(b, 16)));

export async function verify(req: Request, body: string, publicKey: string): Promise<boolean> {
  const sig = req.headers.get("x-signature-ed25519");
  const ts = req.headers.get("x-signature-timestamp");
  if (!sig || !ts) return false;
  try {
    const key = await crypto.subtle.importKey("raw", hex(publicKey), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", key, hex(sig), new TextEncoder().encode(ts + body));
  } catch {
    return false;
  }
}
