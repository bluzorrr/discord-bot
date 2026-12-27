import type { Gateway } from "./gateway.ts";

export interface Env {
  DB: D1Database;
  GATEWAY: DurableObjectNamespace<Gateway>;
  DISCORD_TOKEN: string;
  DISCORD_APPLICATION_ID: string;
  DISCORD_PUBLIC_KEY: string;
  OWNER_ID?: string;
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

export const isOwner = (env: Env, i: Interaction) => !!env.OWNER_ID && i.member?.user.id === env.OWNER_ID.trim();

/** The owner passes every check; admins pass through the Administrator bit. */
export const has = (env: Env, i: Interaction, perm: bigint) =>
  isOwner(env, i) || (BigInt(i.member?.permissions ?? "0") & (perm | (1n << 3n))) !== 0n;

const STYLES = {
  success: { emoji: "<a:clurkySuccess:1518311944468168945> ", color: 0x57f287 },
  fail: { emoji: "<a:clurkyFail:1518312010373267627> ", color: 0xed4245 },
  loading: { emoji: "<a:clurkyLoading:1518328814114181170> ", color: 0x5865f2 },
  notice: { emoji: "<a:clurkyExclamation:1518328359959007273> ", color: 0xfee75c },
  plain: { emoji: "", color: 0x5865f2 },
};
export type Kind = keyof typeof STYLES;
export interface Result { kind: Kind; text: string; recent?: string }

export const ok = (text: string, recent?: string): Result => ({ kind: "success", text, recent });
export const no = (text: string): Result => ({ kind: "fail", text });
export const note = (text: string, recent?: string): Result => ({ kind: "notice", text, recent });

/** Every message the bot sends is built here. */
export const embeds = ({ kind, text, recent }: Result) => [
  { description: (STYLES[kind].emoji + text).slice(0, 4096), color: STYLES[kind].color },
  ...(recent ? [{ description: `${STYLES.notice.emoji}**Actions on this user in the last 24 hours**\n${recent}`.slice(0, 1900), color: STYLES.notice.color }] : []),
];

const message = (result: Result, flags: number) => Response.json({ type: 4, data: { embeds: embeds(result), flags, allowed_mentions: { parse: [] } } });
export const reply = (text: string, kind: Kind = "fail") => message({ kind, text }, 64); // only the caller sees it
export const publicReply = (text: string, kind: Kind = "plain") => message({ kind, text }, 0);

/** Show a loading embed now (Discord allows 3 seconds), then replace it with the result. */
export function defer(env: Env, ctx: ExecutionContext, i: Interaction, work: () => Promise<Result>): Response {
  // Discord must receive the loading message before it can be edited, hence the short wait.
  const shown = new Promise((resolve) => setTimeout(resolve, 600));
  ctx.waitUntil((async () => {
    let result: Result;
    try {
      result = await work();
    } catch (err) {
      console.error(err);
      result = no(String(err).includes(": 403 ")
        ? "Discord refused that. Give my role the permission, and move it above the member's roles."
        : "Something went wrong. Please try again.");
    }
    await shown;
    await api(env, "PATCH", `/webhooks/${env.DISCORD_APPLICATION_ID}/${i.token}/messages/@original`, { embeds: embeds(result), allowed_mentions: { parse: [] } });
  })());
  return message({ kind: "loading", text: "Working on it..." }, 64);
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
