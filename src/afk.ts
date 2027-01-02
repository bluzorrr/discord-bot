/** /afk and b!afk: tells people you're away, takes messages for you, and DMs them when you're back. */
import { type Env, type Interaction, type User, api, embeds, ok, note, no, optionMap } from "./discord.ts";
import { gateway } from "./leveling.ts";

const NOTE_LENGTH = 300;
const NOTES_EACH = 3; // from one person
const NOTES_ALL = 25; // for one absence
const QUIET = 60_000; // one notice per away member, per channel

export interface Note { from_id: string; from_name: string; guild_id: string; text: string }
export type Notice =
  | { kind: "away"; channel_id: string; message_id: string; user_id: string; name: string; since: number }
  | { kind: "back"; user_id: string; name: string; notes: Note[]; channel_id?: string };

export function createAfkTables(sql: SqlStorage): void {
  sql.exec("CREATE TABLE IF NOT EXISTS afk (user_id TEXT PRIMARY KEY, reason TEXT NOT NULL, since INTEGER NOT NULL)");
  sql.exec("CREATE TABLE IF NOT EXISTS afk_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, from_id TEXT, from_name TEXT, guild_id TEXT, text TEXT)");
  sql.exec("CREATE TABLE IF NOT EXISTS notices (id INTEGER PRIMARY KEY AUTOINCREMENT, job TEXT)");
}

/** False when they are away already. */
export function setAway(sql: SqlStorage, user: string, reason: string): boolean {
  if (isAway(sql, user)) return false;
  sql.exec("INSERT INTO afk (user_id, reason, since) VALUES (?, ?, ?)", user, reason, Math.floor(Date.now() / 1000));
  return true;
}

/** Ends an absence and queues the DM of messages left, plus the welcome in `channel` if given. False if they weren't away. */
export function comeBack(sql: SqlStorage, user: string, name: string, channel?: string): boolean {
  if (!isAway(sql, user)) return false;
  const notes = sql.exec("SELECT from_id, from_name, guild_id, text FROM afk_notes WHERE user_id = ? ORDER BY id", user).toArray() as unknown as Note[];
  sql.exec("DELETE FROM afk WHERE user_id = ?", user);
  sql.exec("DELETE FROM afk_notes WHERE user_id = ?", user);
  if (channel || notes.length) queue(sql, { kind: "back", user_id: user, name, notes, channel_id: channel });
  return true;
}

const welcome = (user: string) => ({ content: `<@${user}> You are no longer AFK. Welcome back!`, allowed_mentions: { users: [user] } });

export const isAway = (sql: SqlStorage, user: string) => sql.exec("SELECT 1 FROM afk WHERE user_id = ?", user).toArray().length > 0;

export function leaveNote(sql: SqlStorage, user: string, n: Note): "saved" | "back" | "full" {
  if (!isAway(sql, user)) return "back";
  const count = (where: string, ...args: string[]) => sql.exec(`SELECT COUNT(*) AS n FROM afk_notes WHERE ${where}`, ...args).toArray()[0].n as number;
  if (count("user_id = ?", user) >= NOTES_ALL || count("user_id = ? AND from_id = ?", user, n.from_id) >= NOTES_EACH) return "full";
  sql.exec("INSERT INTO afk_notes (user_id, from_id, from_name, guild_id, text) VALUES (?, ?, ?, ?, ?)", user, n.from_id, n.from_name, n.guild_id, n.text);
  return "saved";
}

const queue = (sql: SqlStorage, job: Notice) => sql.exec("INSERT INTO notices (job) VALUES (?)", JSON.stringify(job));

interface Message { id: string; guild_id: string; channel_id: string; content?: string; author: User; mentions?: User[]; referenced_message?: { author: User } | null }

/** Runs on every member's message. Returns true if something was queued. `recent` remembers who was announced where. */
export function watchAfk(sql: SqlStorage, d: Message, recent: Map<string, number>): boolean {
  // b!afk and b!unafk answer for themselves.
  let queued = !/^b!(un)?afk(\s|$)/i.test(d.content ?? "") && comeBack(sql, d.author.id, d.author.username, d.channel_id);
  // Pings, and replies with the ping switched off.
  const asked = new Map([...(d.mentions ?? []), ...(d.referenced_message ? [d.referenced_message.author] : [])].map((u) => [u.id, u]));
  asked.delete(d.author.id);
  for (const user of [...asked.values()].slice(0, 3)) {
    const row = sql.exec("SELECT since FROM afk WHERE user_id = ?", user.id).toArray()[0];
    const key = `${d.channel_id}:${user.id}`;
    if (!row || Date.now() - (recent.get(key) ?? 0) < QUIET) continue;
    recent.set(key, Date.now());
    queue(sql, { kind: "away", channel_id: d.channel_id, message_id: d.id, user_id: user.id, name: user.username, since: row.since as number });
    queued = true;
  }
  return queued;
}

function ago(seconds: number): string {
  if (seconds < 60) return "less than a minute";
  const parts = [[Math.floor(seconds / 86400), "day"], [Math.floor(seconds / 3600) % 24, "hour"], [Math.floor(seconds / 60) % 60, "minute"]] as const;
  return parts.filter(([n]) => n).slice(0, 2).map(([n, unit]) => `${n} ${unit}${n === 1 ? "" : "s"}`).join(" and ");
}

const escape = (s: string) => s.replace(/[\\`*_~|>[\]()#-]/g, "\\$&");

async function deliver(env: Env, job: Notice): Promise<void> {
  if (job.kind === "away") {
    const time = ago(Math.floor(Date.now() / 1000) - job.since);
    await api(env, "POST", `/channels/${job.channel_id}/messages`, {
      embeds: embeds(note(`\`${job.name}\` has been AFK for \`${time}\`. You can click the button below to leave them a message for when they come back.`)),
      components: [{ type: 1, components: [{ type: 2, style: 2, custom_id: `afk:note:${job.user_id}`, label: "Leave a message" }] }],
      message_reference: { message_id: job.message_id, fail_if_not_exists: false },
      allowed_mentions: { parse: [] },
    });
    return;
  }
  // A channel I can't post in mustn't stop the DM.
  if (job.channel_id) await api(env, "POST", `/channels/${job.channel_id}/messages`, welcome(job.user_id)).catch((err) => console.error(err));
  if (!job.notes.length) return;
  const servers = new Map<string, string>();
  for (const id of new Set(job.notes.map((n) => n.guild_id))) {
    servers.set(id, await api<{ name: string }>(env, "GET", `/guilds/${id}`).then((g) => g.name, () => "a server"));
  }
  const amount = job.notes.length;
  const lines = [`Welcome back \`${job.name}\`. You've received \`${amount}\` message${amount === 1 ? "" : "s"} while you were AFK.`,
    ...job.notes.map((n) => `\n**${escape(n.from_name)}** (<@${n.from_id}>) in **${escape(servers.get(n.guild_id)!)}**\n> ${escape(n.text)}`)];
  // Discord limits how long one message can be.
  const pages = lines.reduce<string[]>((all, line) => {
    if (all.length && all.at(-1)!.length + line.length < 3500) all[all.length - 1] += `\n${line}`;
    else all.push(line);
    return all;
  }, []);
  const dm = await api<{ id: string }>(env, "POST", "/users/@me/channels", { recipient_id: job.user_id });
  for (const [at, page] of pages.entries()) {
    await api(env, "POST", `/channels/${dm.id}/messages`, {
      embeds: embeds(at ? { kind: "notice", text: page } : note(page)), allowed_mentions: { parse: [] },
    });
  }
}

/** Sends what is queued. Returns true if more is waiting. */
export async function runNotices(env: Env, sql: SqlStorage): Promise<boolean> {
  const queued = sql.exec("SELECT * FROM notices ORDER BY id LIMIT 3").toArray() as unknown as { id: number; job: string }[];
  for (const n of queued) {
    sql.exec("DELETE FROM notices WHERE id = ?", n.id);
    await deliver(env, JSON.parse(n.job)).catch((err) => console.error(err));
  }
  return queued.length === 3;
}

export async function afkCommand(env: Env, i: Interaction): Promise<Response> {
  const reason = String(optionMap(i.data!.options).reason ?? "").replace(/`/g, "'").replace(/\s+/g, " ").trim().slice(0, 200);
  if (!(await gateway(env).goAway(i.member!.user.id, reason))) {
    return Response.json({ type: 4, data: { embeds: embeds(no("You're already AFK. Send a message or use `/unafk` to come back.")), allowed_mentions: { parse: [] } } });
  }
  return Response.json({ type: 4, data: { embeds: embeds(ok(reason ? `You're now AFK for: \`${reason}\`` : "You are now AFK")), allowed_mentions: { parse: [] } } });
}

export async function unafkCommand(env: Env, i: Interaction): Promise<Response> {
  const { id, username } = i.member!.user;
  if (!(await gateway(env).comeBack(id, username ?? "there"))) return Response.json({ type: 4, data: { embeds: embeds(no("You're not AFK.")), allowed_mentions: { parse: [] } } });
  return Response.json({ type: 4, data: welcome(id) });
}

const quietly = (result: ReturnType<typeof no>) => Response.json({ type: 4, data: { flags: 64, embeds: embeds(result) } });
const BACK = "They're back now, so you can just message them.";

export async function noteForm(env: Env, i: Interaction): Promise<Response> {
  const user = i.data!.custom_id!.split(":")[2];
  if (user === i.member!.user.id) return quietly(no("That's you."));
  if (!(await gateway(env).away(user))) return quietly(note(BACK));
  return Response.json({ type: 9, data: { custom_id: `afk:save:${user}`, title: "Leave a message", components: [
    { type: 18, label: "Your message", description: "They get it in a DM when they're back", component: { type: 4, style: 2, custom_id: "text", max_length: NOTE_LENGTH } },
  ] } });
}

export async function noteSubmit(env: Env, i: Interaction): Promise<Response> {
  const user = i.data!.custom_id!.split(":")[2];
  const field = (i.data!.components ?? [])[0] as any;
  const text = String(field?.component?.value ?? "").replace(/\s+/g, " ").trim().slice(0, NOTE_LENGTH);
  if (!text) return quietly(no("Write a message first."));
  const from = i.member!.user;
  const saved = await gateway(env).leaveNote(user, { from_id: from.id, from_name: from.username ?? "Someone", guild_id: i.guild_id!, text });
  if (saved === "back") return quietly(note(BACK));
  if (saved === "full") return quietly(no("There are already enough messages waiting for them."));
  return quietly(ok("Saved. They'll get it when they're back."));
}
