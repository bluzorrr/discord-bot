import { tint } from "./messages.ts";
import type { Gateway } from "./gateway.ts";

export interface Env {
  DB: D1Database;
  GATEWAY: DurableObjectNamespace<Gateway>;
  DISCORD_TOKEN: string;
  DISCORD_APPLICATION_ID: string;
  DISCORD_PUBLIC_KEY: string;
  OWNER_ID?: string;
  /** Tests only: how often the /rate tip shows, 0 to 1. */
  TIP_CHANCE?: string;
  /** Tests only: how long a command may take before the loading embed shows. */
  FAST_MS?: string;
  ROBLOX_CLIENT_ID?: string;
  ROBLOX_CLIENT_SECRET?: string;
  ROBLOX_REDIRECT?: string;
  DISCORD_CLIENT_SECRET?: string;
  /** The public address of the web dashboard. */
  DASHBOARD_URL?: string;
  VERSION?: { id: string };
  KLIPY_API_KEY?: string;
  SELF: { run(message: PrefixMessage): Promise<void> };
}

/** A chat message that starts with b!, as it arrives from the Gateway. */
export interface PrefixMessage {
  id: string;
  guild_id: string;
  channel_id: string;
  content: string;
  author: { id: string };
  member: { roles: string[] };
  mentions: User[];
}

export interface User { id: string; username: string; avatar: string | null }
export const avatarUrl = (u: User) =>
  u.avatar
    ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=128`
    : `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(u.id) >> 22n) % 6n)}.png`;

export interface Option { name: string; value?: any; options?: Option[]; focused?: boolean }
export interface Interaction {
  type: number;
  token: string;
  guild_id?: string;
  channel_id?: string;
  /** Set for b! commands, which are answered with ordinary channel messages. */
  prefix?: { messageId: string };
  member?: { user: { id: string; username?: string; primary_guild?: { identity_guild_id: string | null; identity_enabled: boolean | null } | null }; roles: string[]; permissions: string; joined_at?: string };
  /** The message whose button or menu was used. */
  message?: { id: string; flags?: number; interaction_metadata?: { user: { id: string } }; referenced_message?: { author: { id: string } } | null };
  data?: {
    name: string; custom_id?: string; options?: Option[]; values?: string[];
    components?: { components: { custom_id: string; value: string }[] }[];
    resolved?: { users?: Record<string, User>; roles?: Record<string, { name: string }>; attachments?: Record<string, { url: string; content_type?: string; size?: number }> };
  };
}

export const optionMap = (options: Option[] = []): Record<string, any> =>
  Object.fromEntries(options.map((o) => [o.name, o.value]));

const API = "https://discord.com/api/v10";

export async function api<T = any>(env: Env, method: string, path: string, body?: unknown, reason?: string): Promise<T> {
  const headers: Record<string, string> = { Authorization: `Bot ${env.DISCORD_TOKEN}` };
  const isForm = body instanceof FormData;
  if (body !== undefined && !isForm) headers["Content-Type"] = "application/json";
  if (method === "PATCH" && !isForm && body) body = forEdit(body) as unknown;
  if (reason) headers["X-Audit-Log-Reason"] = encodeURIComponent(reason).slice(0, 512);
  const res = await fetch(API + path, { method, headers, body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body) });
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
  MANAGE_NICKNAMES: 1n << 27n,
  MANAGE_ROLES: 1n << 28n,
  MODERATE: 1n << 40n,
};

// Roles with any of these must never be handed out automatically as level rewards.
export const DANGEROUS = [1n, 2n, 3n, 4n, 5n, 13n, 17n, 27n, 28n, 29n, 40n].reduce((all, bit) => all | (1n << bit), 0n);

/** For b! commands whose answer has buttons: replying to the command records who it was for. */
export const replyTo = (i: Interaction) =>
  i.prefix && ["history", "warnings"].includes(i.data!.name)
    ? { message_reference: { message_id: i.prefix.messageId, fail_if_not_exists: false }, allowed_mentions: { parse: [] } }
    : {};

/** Buttons and menus of staff panels, which belong to whoever ran the command. Other buttons are for everyone. */
const PERSONAL = /^(em|rm|ae|hist|warns|cmds|remind|notes):/;
export function someoneElses(env: Env, i: Interaction): boolean {
  if (!PERSONAL.test(i.data!.custom_id ?? "")) return false;
  const by = i.message?.interaction_metadata?.user.id ?? i.message?.referenced_message?.author.id;
  return !!by && by !== i.member!.user.id && !isOwner(env, i);
}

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
  /** Only text and a file, with no box around them. */
  bare: { emoji: "", color: 0 },
};
export type Kind = keyof typeof STYLES;
export interface Result {
  kind: Kind;
  text: string;
  recent?: string;
  title?: string;
  author?: { name: string; icon_url?: string };
  fields?: { name: string; value: string; inline?: boolean }[];
  footer?: string;
  timestamp?: string;
  file?: { name: string; data: Uint8Array };
  image?: string;
  /** Small picture beside the text. */
  thumb?: string;
  /** Further paragraphs, each under its own divider. */
  blocks?: string[];
  color?: number;
  components?: unknown[];
  /** The member a bare message should ping. */
  ping?: string;
  /** Adds the line about /rate. */
  tip?: boolean;
}

const RATE_TIP = "-# You can use **/rate** to rate the bot and share feedback.";
/** True now and then, so the tip turns up on some messages rather than all of them. */
export const sometimes = (env: Env) => Math.random() < Number(env.TIP_CHANCE ?? 0.2);

export const ok = (text: string, recent?: string): Result => ({ kind: "success", text, recent });
export const no = (text: string): Result => ({ kind: "fail", text });
export const note = (text: string, recent?: string): Result => ({ kind: "notice", text, recent });

/** Every message the bot sends is built here. */
export const embeds = (r: Result) => [
  {
    ...((r.text || r.tip) && { description: [r.text && STYLES[r.kind].emoji + r.text, r.tip && RATE_TIP].filter(Boolean).join("\n").slice(0, 4096) }),
    color: STYLES[r.kind].color,
    ...(r.title && { title: r.title }),
    ...(r.author && { author: r.author }),
    ...(r.fields && { fields: r.fields }),
    ...(r.footer && { footer: { text: r.footer } }),
    ...(r.timestamp && { timestamp: r.timestamp }),
    ...(r.file && { image: { url: `attachment://${r.file.name}` } }),
    ...(r.image && { image: { url: r.image } }),
  },
  ...(r.recent ? [{ description: `${STYLES.notice.emoji}**Actions on this user in the last 24 hours**\n${r.recent}`.slice(0, 1900), color: STYLES.notice.color }] : []),
];

/** Components V2 messages: boards, stats, menus and lists. */
export const V2 = 1 << 15;
/** A message turned into V2 by an edit has to drop its old text and embeds explicitly. */
export const forEdit = <T>(payload: T): T =>
  (payload as { flags?: number }).flags! & V2 ? { ...payload, content: null, embeds: [] } : payload;

export const textBlock = (content: string) => ({ type: 10, content: content.slice(0, 3900) });
const divider = () => ({ type: 14, divider: true, spacing: 1 });

/** The V2 version of a result: a coloured box, plus the recent actions in a second one. */
export function layout(r: Result): object[] {
  const head = [r.author && `-# ${r.author.name}`, r.title && `### ${r.title}`, r.text && STYLES[r.kind].emoji + r.text].filter(Boolean).join("\n");
  const inside: object[] = [];
  if (head) inside.push(r.thumb ? { type: 9, components: [textBlock(head)], accessory: { type: 11, media: { url: r.thumb } } } : textBlock(head));
  for (const block of r.blocks ?? []) inside.push(divider(), textBlock(block));
  const picture = r.file ? `attachment://${r.file.name}` : r.image;
  if (picture) inside.push({ type: 12, items: [{ media: { url: picture } }] });
  const foot = [r.footer, r.timestamp && `<t:${Math.floor(Date.parse(r.timestamp) / 1000)}:f>`].filter(Boolean).join(" • ");
  if (foot) inside.push(divider(), textBlock(`-# ${foot}`));
  if (r.tip) inside.push(textBlock(RATE_TIP));
  return [
    { type: 17, accent_color: r.color ?? STYLES[r.kind].color, components: inside },
    ...(r.recent ? [{ type: 17, accent_color: STYLES.notice.color, components: [textBlock(`${STYLES.notice.emoji}**Actions on this user in the last 24 hours**\n${r.recent}`.slice(0, 1900))] }] : []),
  ];
}

/** The body of a message for a result. `v2` forces the V2 look, which a V2 message can never drop. */
export function body(r: Result, v2 = r.kind === "plain"): Record<string, any> {
  if (r.kind === "bare") return { content: [r.text, r.tip && RATE_TIP].filter(Boolean).join("\n"), embeds: [], components: [], allowed_mentions: { parse: [], ...(r.ping && { users: [r.ping] }) } };
  if (v2) return { flags: V2, components: [...layout(r), ...(r.components ?? [])], allowed_mentions: { parse: [] } };
  return { content: "", embeds: embeds(r), components: r.components ?? [], allowed_mentions: { parse: [] } };
}

/** Sends or edits a message, uploading the image when there is one. */
export function send(env: Env, method: string, path: string, r: Result, v2?: boolean): Promise<unknown> {
  const made = { ...body(r, v2 || r.kind === "plain"), ...(r.file && { attachments: [{ id: 0, filename: r.file.name }] }) };
  const payload = method === "PATCH" ? forEdit(made) : made;
  return api(env, method, path, r.file ? upload(payload, r.file) : payload);
}

/** A message body with its picture, as a multipart upload. */
function upload(payload: unknown, file: NonNullable<Result["file"]>): FormData {
  const form = new FormData();
  form.append("payload_json", JSON.stringify(payload));
  form.append("files[0]", new Blob([new Uint8Array(file.data)], { type: "image/png" }), file.name);
  return form;
}

const message = (result: Result, flags: number) => {
  const data = body(result);
  return Response.json({ type: 4, data: { ...data, flags: flags | (data.flags ?? 0) } });
};
export const reply = (text: string, kind: Kind = "fail") => message({ kind, text }, 0);
export const publicReply = (text: string, kind: Kind = "plain") => message({ kind, text }, 0);

const FAST_MS = 2000; // Discord gives 3 seconds for the first answer
const SLOW_MS = 25_000; // Workers stop background work after 30 seconds
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The answer if it arrives in time, otherwise undefined. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => (timer = setTimeout(resolve, ms)));
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Runs a command. A quick result, picture included, is the answer itself, so there is nothing to edit and
 * nothing to get stuck. Only a slow one shows a loading embed first and replaces it.
 */
export async function defer(
  env: Env, ctx: ExecutionContext, i: Interaction, work: () => Promise<Result>,
  { button = false } = {},
): Promise<Response> {
  const v2 = !!((i.message?.flags ?? 0) & V2) && button; // a V2 message stays V2
  const finished = (async () => {
    try {
      return await tint(env, i.guild_id, await work());
    } catch (err) {
      console.error(err);
      return no(String(err).includes(": 403 ")
        ? "Discord refused that. Give my role the permission, and move it above the member's roles."
        : "Something went wrong. Please try again.");
    }
  })();
  const fast = Number(env.FAST_MS ?? FAST_MS);
  const early = fast > 0 ? await within(finished, fast) : undefined;
  if (early) {
    if (early.file && i.prefix) {
      // A b! command has no interaction to answer, so post the picture to the channel.
      ctx.waitUntil(send(env, "POST", `/channels/${i.channel_id}/messages`, early));
      return Response.json({});
    }
    const data = { ...body(early, v2 || early.kind === "plain"), ...(early.file && { attachments: [{ id: 0, filename: early.file.name }] }) };
    const payload = button ? { type: 7, data: forEdit(data) } : { type: 4, data };
    return early.file ? new Response(upload(payload, early.file)) : Response.json(payload);
  }
  // Discord must receive the first response before it can be edited, hence the short wait.
  const shown = i.prefix
    ? api<{ id: string }>(env, "POST", `/channels/${i.channel_id}/messages`, { embeds: embeds({ kind: "loading", text: "Working on it..." }), ...replyTo(i) })
        .then((m) => `/channels/${i.channel_id}/messages/${m.id}`)
    : wait(1200).then(() => `/webhooks/${env.DISCORD_APPLICATION_ID}/${i.token}/messages/@original`);
  ctx.waitUntil((async () => {
    const result = (await within(finished, SLOW_MS)) ?? no("That took too long. Please try again.");
    const path = await shown;
    // A failed edit would leave the loading embed there for good, so try again.
    for (const pause of [1000, 3000, 0]) {
      try {
        const edited = (await send(env, "PATCH", path, result, v2)) as { id?: string; embeds?: unknown[]; attachments?: unknown[] };
        // What Discord says the message now holds, to tell a failed edit from one the app didn't redraw.
        return console.log(`edited ${edited?.id}: ${edited?.embeds?.length ?? 0} embeds, ${edited?.attachments?.length ?? 0} files`);
      } catch (err) {
        console.error(err);
        if (pause) await wait(pause);
      }
    }
  })());
  if (button) return Response.json({ type: 6 }); // keep the current page until the new one is ready
  return message({ kind: "loading", text: "Working on it..." }, 0);
}

/** Previous and next buttons; `id` receives the page to open. */
export const pager = (page: number, pages: number, id: (page: number) => string) =>
  pages < 2 ? [] : [{ type: 1, components: [
    { type: 2, style: 1, emoji: { name: "◀️" }, custom_id: id(page - 1), disabled: page <= 0 },
    { type: 2, style: 1, emoji: { name: "▶️" }, custom_id: id(page + 1), disabled: page >= pages - 1 },
  ] }];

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
