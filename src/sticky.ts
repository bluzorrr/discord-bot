/** Sticky roles (given back on rejoin) and sticky messages (kept at the bottom of a channel). Both are set up on the dashboard. */
import { type Env, api, embeds, DANGEROUS } from "./discord.ts";

export const MAX_STICKIES = 10;
export interface Sticky { channel_id: string; guild_id: string; text: string; message_id: string | null; due: number | null }
const DELAY = 5000; // a busy channel gets at most one repost this often
const MOST_ROLES = 20;

export function createStickyTables(sql: SqlStorage): void {
  sql.exec("CREATE TABLE IF NOT EXISTS sticky_role_guilds (guild_id TEXT PRIMARY KEY, cursor TEXT)");
  sql.exec("CREATE TABLE IF NOT EXISTS member_roles (guild_id TEXT, user_id TEXT, roles TEXT NOT NULL, PRIMARY KEY (guild_id, user_id))");
  sql.exec("CREATE TABLE IF NOT EXISTS stickies (channel_id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, text TEXT NOT NULL, message_id TEXT, due INTEGER)");
}

// --- roles

export const rolesOn = (sql: SqlStorage, guild: string) => sql.exec("SELECT 1 FROM sticky_role_guilds WHERE guild_id = ?", guild).toArray().length > 0;

export function switchRoles(sql: SqlStorage, guild: string, on: boolean): void {
  if (on) return void (rolesOn(sql, guild) || sql.exec("INSERT INTO sticky_role_guilds (guild_id, cursor) VALUES (?, '0')", guild));
  sql.exec("DELETE FROM sticky_role_guilds WHERE guild_id = ?", guild);
  sql.exec("DELETE FROM member_roles WHERE guild_id = ?", guild);
}

export function remember(sql: SqlStorage, guild: string, user: string, roles: string[]): void {
  if (!rolesOn(sql, guild)) return;
  if (roles.length) sql.exec("INSERT OR REPLACE INTO member_roles (guild_id, user_id, roles) VALUES (?, ?, ?)", guild, user, JSON.stringify(roles));
  else sql.exec("DELETE FROM member_roles WHERE guild_id = ? AND user_id = ?", guild, user);
}

/** After switching on, notes what everyone already has, a page at a time. Returns true if more is left. */
export async function snapshot(env: Env, sql: SqlStorage): Promise<boolean> {
  const row = sql.exec("SELECT guild_id, cursor FROM sticky_role_guilds WHERE cursor IS NOT NULL LIMIT 1").toArray()[0];
  if (!row) return false;
  const guild = row.guild_id as string;
  const members = await api<{ user: { id: string; bot?: boolean }; roles: string[] }[]>(env, "GET", `/guilds/${guild}/members?limit=1000&after=${row.cursor}`)
    .catch((err) => (console.error(err), []));
  for (const m of members) if (!m.user.bot) remember(sql, guild, m.user.id, m.roles);
  sql.exec("UPDATE sticky_role_guilds SET cursor = ? WHERE guild_id = ?", members.length === 1000 ? members.at(-1)!.user.id : null, guild);
  return sql.exec("SELECT 1 FROM sticky_role_guilds WHERE cursor IS NOT NULL LIMIT 1").toArray().length > 0;
}

export async function restoreRoles(env: Env, sql: SqlStorage, guild: string, user: string): Promise<void> {
  const row = sql.exec("SELECT roles FROM member_roles WHERE guild_id = ? AND user_id = ?", guild, user).toArray()[0];
  if (!row) return;
  // Someone jailed gets the jail role back instead, which is handled separately.
  if (await env.DB.prepare("SELECT 1 FROM jailed WHERE guild_id = ? AND user_id = ?").bind(guild, user).first()) return;
  const [{ roles }, me] = await Promise.all([
    api<{ roles: { id: string; permissions: string; managed: boolean; position: number }[] }>(env, "GET", `/guilds/${guild}`),
    api<{ roles: string[] }>(env, "GET", `/guilds/${guild}/members/${env.DISCORD_APPLICATION_ID}`),
  ]);
  const mine = Math.max(0, ...roles.filter((r) => me.roles.includes(r.id)).map((r) => r.position));
  const saved: string[] = JSON.parse(row.roles as string);
  // Never a role with moderation or admin permissions: leaving and coming back mustn't restore power that was meant to end.
  const back = roles.filter((r) => saved.includes(r.id) && r.id !== guild && !r.managed && r.position < mine && (BigInt(r.permissions) & DANGEROUS) === 0n);
  for (const role of back.slice(0, MOST_ROLES)) {
    await api(env, "PUT", `/guilds/${guild}/members/${user}/roles/${role.id}`, undefined, "Sticky roles").catch((err) => console.error(err));
  }
}

// --- messages

export const stickies = (sql: SqlStorage, guild: string) => sql.exec("SELECT * FROM stickies WHERE guild_id = ? ORDER BY channel_id", guild).toArray() as unknown as Sticky[];

/** False when the server already has as many as it may. */
export function setSticky(sql: SqlStorage, guild: string, channel: string, text: string): boolean {
  const all = stickies(sql, guild);
  const old = all.find((s) => s.channel_id === channel);
  if (!old && all.length >= MAX_STICKIES) return false;
  sql.exec("INSERT OR REPLACE INTO stickies (channel_id, guild_id, text, message_id, due) VALUES (?, ?, ?, ?, ?)", channel, guild, text, old?.message_id ?? null, Date.now());
  return true;
}

export async function removeSticky(env: Env, sql: SqlStorage, guild: string, channel: string): Promise<void> {
  const old = stickies(sql, guild).find((s) => s.channel_id === channel);
  if (!old) return;
  sql.exec("DELETE FROM stickies WHERE channel_id = ?", channel);
  if (old.message_id) await api(env, "DELETE", `/channels/${channel}/messages/${old.message_id}`).catch((err) => console.error(err));
}

/** Someone wrote in a channel. Returns when its sticky should move down, in milliseconds, or null. */
export function bump(sql: SqlStorage, channel: string): number | null {
  const row = sql.exec("SELECT due FROM stickies WHERE channel_id = ?", channel).toArray()[0];
  if (!row || row.due !== null) return null;
  const due = Date.now() + DELAY;
  sql.exec("UPDATE stickies SET due = ? WHERE channel_id = ?", due, channel);
  return due;
}

/** Reposts those that are due. Returns when to come back, or null. */
export async function runStickies(env: Env, sql: SqlStorage): Promise<number | null> {
  const due = sql.exec("SELECT * FROM stickies WHERE due <= ? ORDER BY due LIMIT 3", Date.now()).toArray() as unknown as Sticky[];
  for (const s of due) {
    sql.exec("UPDATE stickies SET due = NULL WHERE channel_id = ?", s.channel_id);
    try {
      if (s.message_id) await api(env, "DELETE", `/channels/${s.channel_id}/messages/${s.message_id}`).catch(() => {}); // already gone is fine
      const sent = await api<{ id: string }>(env, "POST", `/channels/${s.channel_id}/messages`, { embeds: embeds({ kind: "plain", text: s.text }), allowed_mentions: { parse: [] } });
      sql.exec("UPDATE stickies SET message_id = ? WHERE channel_id = ?", sent.id, s.channel_id);
    } catch (err) {
      console.error(err);
    }
  }
  return (sql.exec("SELECT MIN(due) AS due FROM stickies").toArray()[0].due as number | null) ?? null;
}
