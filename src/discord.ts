export interface Env {
  DB: D1Database;
  DISCORD_TOKEN: string;
  DISCORD_APPLICATION_ID: string;
  DISCORD_PUBLIC_KEY: string;
}

export interface Interaction {
  type: number;
  token: string;
  guild_id?: string;
  channel_id?: string;
  member?: { user: { id: string; username: string }; roles: string[]; permissions: string };
  data?: {
    name?: string;
    custom_id?: string;
    options?: Option[];
    values?: string[];
    components?: { component?: { custom_id: string; value: string } }[];
  };
}
export interface Option { name: string; value?: string; options?: Option[] }

export const optionMap = (options: Option[] = []): Record<string, string> =>
  Object.fromEntries(options.map((o) => [o.name, o.value!]));

const API = "https://discord.com/api/v10";

export async function api<T = any>(env: Env, method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { Authorization: `Bot ${env.DISCORD_TOKEN}` };
  const isForm = body instanceof FormData;
  if (body !== undefined && !isForm) headers["Content-Type"] = "application/json";
  const res = await fetch(API + path, {
    method,
    headers,
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Discord ${method} ${path}: ${res.status} ${await res.text()}`);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

const EPHEMERAL = 64;
const json = (body: unknown) => Response.json(body);
export const reply = (content: string) => json({ type: 4, data: { content, flags: EPHEMERAL, allowed_mentions: { parse: [] } } });

/** Acknowledge now (Discord allows 3 seconds), then edit the reply when the work finishes. */
export function defer(env: Env, ctx: ExecutionContext, i: Interaction, work: () => Promise<string>): Response {
  ctx.waitUntil((async () => {
    let content: string;
    try {
      content = await work();
    } catch (err) {
      console.error(err);
      content = "Something went wrong. Check that the bot's role has the permissions it needs.";
    }
    await api(env, "PATCH", `/webhooks/${env.DISCORD_APPLICATION_ID}/${i.token}/messages/@original`, { content, allowed_mentions: { parse: [] } });
  })());
  return json({ type: 5, data: { flags: EPHEMERAL } });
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

export const PERM = {
  MANAGE_GUILD: 1n << 5n,
  VIEW: 1n << 10n,
  SEND: 1n << 11n,
  EMBED: 1n << 14n,
  ATTACH: 1n << 15n,
  HISTORY: 1n << 16n,
};
export const isAdmin = (i: Interaction) => (BigInt(i.member?.permissions ?? "0") & PERM.MANAGE_GUILD) !== 0n;
