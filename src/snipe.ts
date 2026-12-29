/** /snipe: the last deleted message, edit or removed reaction in a channel. The Gateway notes them down. */
import { type Env, type Interaction, defer, reply, has, note, PERM, type Result } from "./discord.ts";
import { gateway } from "./leveling.ts";

type Sql = { exec(query: string, ...bindings: unknown[]): { toArray(): any[] } };
export type SnipeKind = "message" | "edit" | "reaction";
export interface Snipe { author: string; content?: string; after?: string; image?: string; emoji?: string; message?: string; at: number }

const KEEP = 6 * 3600_000; // how long a message's text is remembered, in case it's deleted or edited
const SHOW = 3600_000; // how long something can be sniped

export function createSnipeTables(sql: Sql): void {
  sql.exec("CREATE TABLE IF NOT EXISTS msgs (id TEXT PRIMARY KEY, channel TEXT, author TEXT, content TEXT, image TEXT, at INTEGER)");
  sql.exec("CREATE INDEX IF NOT EXISTS msgs_at ON msgs (at)");
  sql.exec("CREATE TABLE IF NOT EXISTS snipes (channel TEXT, kind TEXT, data TEXT, at INTEGER, PRIMARY KEY (channel, kind))");
}

const put = (sql: Sql, channel: string, kind: SnipeKind, snipe: Snipe) =>
  sql.exec("INSERT OR REPLACE INTO snipes VALUES (?, ?, ?, ?)", channel, kind, JSON.stringify(snipe), snipe.at);
const known = (sql: Sql, id: string) => sql.exec("SELECT * FROM msgs WHERE id = ?", id).toArray()[0];

/** Gateway events that matter to /snipe. */
export function watchSnipes(sql: Sql, t: string, d: any, now = Date.now()): void {
  if (t === "MESSAGE_CREATE") {
    if (!d.id || !d.guild_id || d.author.bot || d.webhook_id || (d.type !== 0 && d.type !== 19)) return;
    const image = d.attachments?.[0]?.url ?? null;
    sql.exec("INSERT OR REPLACE INTO msgs VALUES (?, ?, ?, ?, ?, ?)", d.id, d.channel_id, d.author.id, d.content ?? "", image, now);
  } else if (t === "MESSAGE_DELETE") {
    const old = known(sql, d.id);
    if (!old) return;
    put(sql, old.channel, "message", { author: old.author, content: old.content, image: old.image ?? undefined, at: now });
    sql.exec("DELETE FROM msgs WHERE id = ?", d.id);
  } else if (t === "MESSAGE_UPDATE") {
    const old = known(sql, d.id);
    // Link previews also arrive as updates, without an edit time or a change of text.
    if (!old || !d.edited_timestamp || typeof d.content !== "string" || d.content === old.content) return;
    put(sql, old.channel, "edit", { author: old.author, content: old.content, after: d.content, at: now });
    sql.exec("UPDATE msgs SET content = ? WHERE id = ?", d.content, d.id);
  } else if (t === "MESSAGE_REACTION_REMOVE" && d.guild_id) {
    const emoji = d.emoji.id ? `<${d.emoji.animated ? "a" : ""}:${d.emoji.name}:${d.emoji.id}>` : d.emoji.name;
    put(sql, d.channel_id, "reaction", { author: d.user_id, emoji, message: `https://discord.com/channels/${d.guild_id}/${d.channel_id}/${d.message_id}`, at: now });
  }
}

export function forgetOld(sql: Sql, now = Date.now()): void {
  sql.exec("DELETE FROM msgs WHERE at < ?", now - KEEP);
  sql.exec("DELETE FROM snipes WHERE at < ?", now - SHOW);
}

export function lastSnipe(sql: Sql, channel: string, kind: SnipeKind, now = Date.now()): Snipe | null {
  const row = sql.exec("SELECT data FROM snipes WHERE channel = ? AND kind = ? AND at >= ?", channel, kind, now - SHOW).toArray()[0];
  return row ? JSON.parse(row.data) : null;
}

const quote = (text?: string) => (text ? text.slice(0, 1500).split("\n").map((line) => `> ${line}`).join("\n") : "> *no text*");

export function snipeCommand(env: Env, ctx: ExecutionContext, i: Interaction): Response | Promise<Response> {
  // Deleted messages can hold things people took back on purpose, so this is for moderators.
  if (!has(env, i, PERM.MANAGE_MESSAGES)) return reply("You need the Manage Messages permission.");
  const kind = i.data!.options![0].name as SnipeKind;
  return defer(env, ctx, i, async (): Promise<Result> => {
    const s = await gateway(env).snipe(i.channel_id!, kind);
    if (!s) return note("Nothing to snipe here from the last hour.");
    const when = `<t:${Math.floor(s.at / 1000)}:R>`;
    if (kind === "reaction") return { kind: "plain", title: "Removed reaction", text: `<@${s.author}> removed ${s.emoji} ${when} from [this message](${s.message}).` };
    return {
      kind: "plain",
      title: kind === "edit" ? "Edited message" : "Deleted message",
      text: `<@${s.author}> ${when}`,
      blocks: kind === "edit" ? [`**Before**\n${quote(s.content)}`, `**After**\n${quote(s.after)}`] : [quote(s.content)],
      image: s.image,
    };
  });
}
