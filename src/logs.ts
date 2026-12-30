/**
 * Server logs, set up on the web dashboard only. The Gateway hands every event to watch(), which queues
 * what the server wants logged; flush() posts the queue from the alarm, several to a message.
 * Role and channel changes come from Discord's audit log, which also says who made them.
 */
import { type Env, api } from "./discord.ts";

type Sql = { exec(query: string, ...bindings: unknown[]): { toArray(): any[] } };

export const LOG_GROUPS = [
  ["Messages", [["message_delete", "Message delete"], ["message_edit", "Message edit"], ["image_delete", "Image delete"]]],
  ["Member roles", [["role_add", "Role given to a member"], ["role_remove", "Role removed from a member"]]],
  ["Roles", [["role_create", "Role created"], ["role_update", "Role edited"], ["role_delete", "Role deleted"]]],
  ["Channels", [["channel_create", "Channel created"], ["channel_delete", "Channel deleted"]]],
  ["Voice", [["voice_join", "Voice channel join"], ["voice_leave", "Voice channel leave"], ["voice_move", "Voice channel move"]]],
  ["Honeypot", [["honeypot", "Honeypot catches"]]],
] as const;
export type LogEvent = (typeof LOG_GROUPS)[number][1][number][0];
export const LOG_EVENTS: LogEvent[] = LOG_GROUPS.flatMap(([, events]) => events.map(([key]) => key));
export type LogChannels = Partial<Record<LogEvent, string>>;

/** How long message text is remembered in servers that log deletes and edits. */
export const LOG_KEEP = 24 * 3600_000;

interface File { url: string; proxy?: string; name: string; type: string; size: number }
interface Embed { title: string; description: string; color: number; timestamp: string; footer?: { text: string } }
interface Job { channel: string; embed: Embed; files?: File[] }

const RED = 0xef4444, GREEN = 0x22c55e, YELLOW = 0xf59e0b;
const MAX_QUEUE = 500;
const MAX_FILES = 4, MAX_BYTES = 8 * 1024 * 1024;

export function createLogTables(sql: Sql): void {
  sql.exec("CREATE TABLE IF NOT EXISTS log_channels (guild_id TEXT, event TEXT, channel_id TEXT, PRIMARY KEY (guild_id, event))");
  sql.exec("CREATE TABLE IF NOT EXISTS log_queue (id INTEGER PRIMARY KEY AUTOINCREMENT, job TEXT)");
  sql.exec("CREATE TABLE IF NOT EXISTS log_msgs (id TEXT PRIMARY KEY, channel TEXT, author TEXT, name TEXT, content TEXT, files TEXT, at INTEGER)");
  sql.exec("CREATE INDEX IF NOT EXISTS log_msgs_at ON log_msgs (at)");
  sql.exec("CREATE TABLE IF NOT EXISTS voice (guild_id TEXT, user_id TEXT, channel_id TEXT, PRIMARY KEY (guild_id, user_id))");
}

export const logChannels = (sql: Sql, guild: string): LogChannels =>
  Object.fromEntries(sql.exec("SELECT event, channel_id FROM log_channels WHERE guild_id = ?", guild).toArray().map((r) => [r.event, r.channel_id]));

export function setLogChannels(sql: Sql, guild: string, chosen: LogChannels): void {
  sql.exec("DELETE FROM log_channels WHERE guild_id = ?", guild);
  for (const event of LOG_EVENTS) if (chosen[event]) sql.exec("INSERT INTO log_channels VALUES (?, ?, ?)", guild, event, chosen[event]);
}

export const forgetOldLogs = (sql: Sql, now = Date.now()): void => void sql.exec("DELETE FROM log_msgs WHERE at < ?", now - LOG_KEEP);

const name = (text: string) => text.replace(/([\\_*`~|>])/g, "\\$1");
const quote = (text: string) => (text ? text.slice(0, 1500).split("\n").map((l) => `> ${l}`).join("\n") : "> *no text*");
const isImage = (f: File) => f.type.startsWith("image/");
const embed = (title: string, color: number, lines: string[], now: number, footer?: string): Embed =>
  ({ title, color, description: lines.join("\n").slice(0, 4000), timestamp: new Date(now).toISOString(), ...(footer && { footer: { text: footer } }) });

// The permissions worth naming when a role is edited.
const PERMISSIONS: Record<number, string> = {
  0: "Create Invite", 1: "Kick Members", 2: "Ban Members", 3: "Administrator", 4: "Manage Channels", 5: "Manage Server", 6: "Add Reactions",
  7: "View Audit Log", 10: "View Channels", 11: "Send Messages", 13: "Manage Messages", 14: "Embed Links", 15: "Attach Files", 16: "Read History",
  17: "Mention Everyone", 18: "External Emojis", 20: "Connect", 21: "Speak", 22: "Mute Members", 23: "Deafen Members", 24: "Move Members",
  26: "Change Nickname", 27: "Manage Nicknames", 28: "Manage Roles", 29: "Manage Webhooks", 30: "Manage Expressions", 31: "Use Commands",
  34: "Manage Threads", 40: "Timeout Members",
};
const permissionNames = (bits: bigint) => Object.entries(PERMISSIONS).filter(([bit]) => bits & (1n << BigInt(bit))).map(([, label]) => label);

interface Change { key: string; old_value?: any; new_value?: any }

function describeRole(changes: Change[]): string[] {
  const lines: string[] = [];
  for (const c of changes) {
    const yes = (v: unknown) => (v ? "yes" : "no");
    if (c.key === "name") lines.push(`**Name:** ${name(String(c.old_value))} → ${name(String(c.new_value))}`);
    else if (c.key === "color") lines.push(`**Colour:** #${Number(c.old_value ?? 0).toString(16).padStart(6, "0")} → #${Number(c.new_value ?? 0).toString(16).padStart(6, "0")}`);
    else if (c.key === "hoist") lines.push(`**Shown separately:** ${yes(c.new_value)}`);
    else if (c.key === "mentionable") lines.push(`**Mentionable:** ${yes(c.new_value)}`);
    else if (c.key === "permissions") {
      const before = BigInt(c.old_value ?? 0), after = BigInt(c.new_value ?? 0);
      const gained = permissionNames(after & ~before), lost = permissionNames(before & ~after);
      if (gained.length) lines.push(`**Permissions added:** ${gained.join(", ")}`);
      if (lost.length) lines.push(`**Permissions removed:** ${lost.join(", ")}`);
      if (!gained.length && !lost.length) lines.push("**Permissions changed**");
    } else if (c.key === "icon_hash" || c.key === "unicode_emoji") lines.push("**Icon changed**");
  }
  return lines;
}

const CHANNEL_KINDS: Record<number, string> = { 0: "Text", 2: "Voice", 4: "Category", 5: "Announcement", 13: "Stage", 15: "Forum", 16: "Media" };

/** Takes in one Gateway event. Returns true if it queued something to post. */
export function watch(sql: Sql, t: string, d: any, now = Date.now()): boolean {
  if (t === "GUILD_CREATE") {
    // Who is in voice right now, so the first leave or move after a reconnect is right.
    sql.exec("DELETE FROM voice WHERE guild_id = ?", d.id);
    for (const v of d.voice_states ?? []) if (v.channel_id) sql.exec("INSERT OR REPLACE INTO voice VALUES (?, ?, ?)", d.id, v.user_id, v.channel_id);
    return false;
  }
  const guild: string | undefined = d?.guild_id;
  if (!guild) return false;
  const to = logChannels(sql, guild);
  let queued = false;
  const queue = (channel: string | undefined, e: Embed, files?: File[]) => {
    if (!channel) return;
    if (sql.exec("SELECT COUNT(*) AS n FROM log_queue").toArray()[0].n >= MAX_QUEUE) return;
    sql.exec("INSERT INTO log_queue (job) VALUES (?)", JSON.stringify({ channel, embed: e, ...(files?.length && { files }) } satisfies Job));
    queued = true;
  };

  if (t === "VOICE_STATE_UPDATE") {
    const before: string | undefined = sql.exec("SELECT channel_id FROM voice WHERE guild_id = ? AND user_id = ?", guild, d.user_id).toArray()[0]?.channel_id;
    const after: string | undefined = d.channel_id ?? undefined;
    if (before === after) return false; // muting and the like
    if (after) sql.exec("INSERT OR REPLACE INTO voice VALUES (?, ?, ?)", guild, d.user_id, after);
    else sql.exec("DELETE FROM voice WHERE guild_id = ? AND user_id = ?", guild, d.user_id);
    const who = `<@${d.user_id}>${d.member?.user ? ` (${name(d.member.user.username)})` : ""}`;
    const footer = `User ID: ${d.user_id}`;
    if (!before) queue(to.voice_join, embed("Joined voice", GREEN, [`${who} joined <#${after}>`], now, footer));
    else if (!after) queue(to.voice_leave, embed("Left voice", RED, [`${who} left <#${before}>`], now, footer));
    else queue(to.voice_move, embed("Moved voice channel", YELLOW, [`${who} moved from <#${before}> to <#${after}>`], now, footer));
  } else if (t === "GUILD_AUDIT_LOG_ENTRY_CREATE") {
    const changes: Change[] = d.changes ?? [];
    const value = (key: string) => { const c = changes.find((c) => c.key === key); return c?.new_value ?? c?.old_value; };
    const by = d.user_id ? [`**By:** <@${d.user_id}>`] : [];
    const why = d.reason ? [`**Reason:** ${name(String(d.reason).slice(0, 300))}`] : [];
    const footer = `ID: ${d.target_id}`;
    const post = (event: LogEvent, title: string, color: number, lines: string[]) => queue(to[event], embed(title, color, [...lines, ...by, ...why], now, footer));
    if (d.action_type === 25) {
      const list = (key: string) => ((changes.find((c) => c.key === key)?.new_value ?? []) as { id: string }[]).map((r) => `<@&${r.id}>`).join(" ");
      const added = list("$add"), removed = list("$remove");
      if (added) post("role_add", "Role given", GREEN, [`**Member:** <@${d.target_id}>`, `**Given:** ${added}`]);
      if (removed) post("role_remove", "Role removed", RED, [`**Member:** <@${d.target_id}>`, `**Removed:** ${removed}`]);
    } else if (d.action_type === 30) {
      post("role_create", "Role created", GREEN, [`**Role:** <@&${d.target_id}>${value("name") ? ` (${name(String(value("name")))})` : ""}`]);
    } else if (d.action_type === 31) {
      const lines = describeRole(changes);
      if (lines.length) post("role_update", "Role edited", YELLOW, [`**Role:** <@&${d.target_id}>`, ...lines]);
    } else if (d.action_type === 32) {
      post("role_delete", "Role deleted", RED, [`**Role:** ${name(String(value("name") ?? "unknown"))}`]);
    } else if (d.action_type === 10 || d.action_type === 12) {
      const made = d.action_type === 10;
      const kind = CHANNEL_KINDS[value("type") as number] ?? "Unknown";
      const label = name(String(value("name") ?? "unknown"));
      post(made ? "channel_create" : "channel_delete", made ? "Channel created" : "Channel deleted", made ? GREEN : RED,
        [`**Channel:** ${made ? `<#${d.target_id}> (${label})` : label}`, `**Type:** ${kind}`]);
    }
  } else if (t === "MESSAGE_CREATE" || t === "MESSAGE_UPDATE" || t === "MESSAGE_DELETE" || t === "MESSAGE_DELETE_BULK") {
    if (!to.message_delete && !to.message_edit && !to.image_delete) return false;
    const files = (list: any[] | undefined): File[] =>
      (list ?? []).map((a) => ({ url: a.url, proxy: a.proxy_url, name: a.filename ?? "file", type: a.content_type ?? "", size: a.size ?? 0 }));
    const known = (id: string) => sql.exec("SELECT * FROM log_msgs WHERE id = ?", id).toArray()[0];
    const author = (m: any) => `**Author:** <@${m.author}> (${name(m.name)})`;

    if (t === "MESSAGE_CREATE") {
      if (!d.id || d.author.bot || d.webhook_id || (d.type !== 0 && d.type !== 19)) return false;
      sql.exec("INSERT OR REPLACE INTO log_msgs VALUES (?, ?, ?, ?, ?, ?, ?)",
        d.id, d.channel_id, d.author.id, d.author.username ?? d.author.id, d.content ?? "", JSON.stringify(files(d.attachments)), now);
    } else if (t === "MESSAGE_UPDATE") {
      const old = known(d.id);
      if (!old || !d.edited_timestamp || typeof d.content !== "string") return false;
      const lines = [author(old), `**Channel:** <#${old.channel}> · [Jump to message](https://discord.com/channels/${guild}/${old.channel}/${d.id})`];
      const footer = `User ID: ${old.author}`;
      const had: File[] = JSON.parse(old.files);
      const has: File[] = Array.isArray(d.attachments) ? files(d.attachments) : had;
      if (d.content !== old.content) queue(to.message_edit, embed("Message edited", YELLOW, [...lines, "**Before**", quote(old.content), "**After**", quote(d.content)], now, footer));
      const gone = had.filter((f) => isImage(f) && !has.some((h) => h.name === f.name && h.size === f.size));
      if (gone.length) queue(to.image_delete, embed("Image removed from a message", RED, lines, now, footer), gone);
      sql.exec("UPDATE log_msgs SET content = ?, files = ? WHERE id = ?", d.content, JSON.stringify(has), d.id);
    } else if (t === "MESSAGE_DELETE") {
      const old = known(d.id);
      if (!old) return false; // too old, or from before logging was on
      sql.exec("DELETE FROM log_msgs WHERE id = ?", d.id);
      const all: File[] = JSON.parse(old.files);
      const images = all.filter(isImage), others = all.filter((f) => !isImage(f));
      const lines = [author(old), `**Channel:** <#${old.channel}>`];
      const text = [...lines, quote(old.content), ...(others.length ? [`**Files:** ${others.map((f) => name(f.name)).join(", ")}`] : [])];
      const footer = `User ID: ${old.author}`;
      // One post when both go to the same place; an image with no text needs only the image log.
      const together = !!images.length && to.image_delete === to.message_delete;
      if (together) queue(to.message_delete, embed("Message deleted", RED, text, now, footer), images);
      else {
        if (images.length) queue(to.image_delete, embed("Image deleted", RED, lines, now, footer), images);
        if (old.content || others.length || !images.length || !to.image_delete) queue(to.message_delete, embed("Message deleted", RED, text, now, footer));
      }
    } else {
      const lines: string[] = [];
      for (const id of d.ids ?? []) {
        const old = known(id);
        if (!old) continue;
        sql.exec("DELETE FROM log_msgs WHERE id = ?", id);
        lines.push(`**${name(old.name)}:** ${String(old.content || "*no text*").replaceAll("\n", " ").slice(0, 150)}`);
      }
      queue(to.message_delete, embed("Messages bulk deleted", RED, [`**${d.ids?.length ?? 0}** messages in <#${d.channel_id}>`, ...lines], now));
    }
  }
  return queued;
}

const length = (e: Embed) => e.title.length + e.description.length + (e.footer?.text.length ?? 0);

/** Deleted attachments can disappear from Discord quickly, so both of its addresses are tried. */
async function download(file: File): Promise<ArrayBuffer | null> {
  for (const url of [file.url, file.proxy]) {
    if (!url) continue;
    const res = await fetch(url).catch(() => null);
    if (res?.ok) return res.arrayBuffer();
  }
  return null;
}

async function postFiles(env: Env, job: Job): Promise<void> {
  const form = new FormData();
  const attachments: { id: number; filename: string }[] = [];
  let bytes = 0, missed = 0;
  for (const file of job.files!) {
    const data = attachments.length < MAX_FILES && bytes + file.size <= MAX_BYTES ? await download(file) : null;
    if (!data) { missed++; continue; }
    bytes += data.byteLength;
    const filename = `${attachments.length + 1}-${file.name.replace(/[^\w.-]/g, "_").slice(-60)}`;
    form.append(`files[${attachments.length}]`, new Blob([data], { type: file.type }), filename);
    attachments.push({ id: attachments.length, filename });
  }
  const e = missed ? { ...job.embed, description: `${job.embed.description}\n*${missed} image${missed === 1 ? "" : "s"} couldn't be saved.*` } : job.embed;
  const payload = { embeds: [e], allowed_mentions: { parse: [] }, ...(attachments.length && { attachments }) };
  if (!attachments.length) return void (await api(env, "POST", `/channels/${job.channel}/messages`, payload));
  form.append("payload_json", JSON.stringify(payload));
  await api(env, "POST", `/channels/${job.channel}/messages`, form);
}

/** Posts some of the queue. Returns true if there is more. */
export async function flushLogs(env: Env, sql: Sql): Promise<boolean> {
  const rows = sql.exec("SELECT * FROM log_queue ORDER BY id LIMIT 30").toArray() as { id: number; job: string }[];
  // Embeds for the same channel share a message, up to Discord's limits of 10 and 6000 characters.
  const posts: { ids: number[]; jobs: Job[] }[] = [];
  const open = new Map<string, (typeof posts)[number]>();
  for (const row of rows) {
    const job = JSON.parse(row.job) as Job;
    let post = open.get(job.channel);
    if (!post || job.files || post.jobs.length >= 10 || post.jobs.reduce((n, j) => n + length(j.embed), length(job.embed)) > 5800) {
      post = { ids: [], jobs: [] };
      posts.push(post);
      if (job.files) open.delete(job.channel);
      else open.set(job.channel, post);
    }
    post.ids.push(row.id);
    post.jobs.push(job);
  }
  for (const post of posts.slice(0, 4)) {
    for (const id of post.ids) sql.exec("DELETE FROM log_queue WHERE id = ?", id);
    try {
      const [first] = post.jobs;
      if (first.files) await postFiles(env, first);
      else await api(env, "POST", `/channels/${first.channel}/messages`, { embeds: post.jobs.map((j) => j.embed), allowed_mentions: { parse: [] } });
    } catch (err) {
      console.error(err);
    }
  }
  return sql.exec("SELECT COUNT(*) AS n FROM log_queue").toArray()[0].n > 0;
}
