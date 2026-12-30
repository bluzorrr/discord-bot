/** XP storage. It lives in the Durable Object's own SQLite database. */
type Sql = { exec(query: string, ...bindings: unknown[]): { toArray(): any[] } };

export const xpForNext = (level: number) => 5 * level * level + 50 * level + 100;

export function levelFor(xp: number): { level: number; into: number; need: number } {
  let level = 0;
  while (xp >= xpForNext(level)) xp -= xpForNext(level++);
  return { level, into: xp, need: xpForNext(level) };
}

/** The total XP at which a level begins. */
export function xpAt(level: number): number {
  let total = 0;
  for (let l = 0; l < level; l++) total += xpForNext(l);
  return total;
}

export function createTables(sql: Sql): void {
  sql.exec("CREATE TABLE IF NOT EXISTS xp (guild_id TEXT, user_id TEXT, xp INTEGER NOT NULL, last INTEGER NOT NULL, PRIMARY KEY (guild_id, user_id))");
  sql.exec("CREATE INDEX IF NOT EXISTS xp_rank ON xp (guild_id, xp DESC)");
  sql.exec("CREATE TABLE IF NOT EXISTS settings (guild_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, channel_id TEXT)");
  sql.exec("CREATE TABLE IF NOT EXISTS rewards (guild_id TEXT, level INTEGER, role_id TEXT, PRIMARY KEY (guild_id, level))");
  sql.exec("CREATE TABLE IF NOT EXISTS boosts (guild_id TEXT, kind TEXT, target TEXT, multiplier REAL, PRIMARY KEY (guild_id, target))");
  sql.exec("CREATE TABLE IF NOT EXISTS pending (id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT, user_id TEXT, level INTEGER, channel_id TEXT)");
}

export const MAX_BOOSTS = 25;
export const MULTIPLIERS = [1.25, 1.5, 2, 3, 5];
export interface Boost { kind: "role" | "channel"; target: string; multiplier: number }

export const boosts = (sql: Sql, guild: string): Boost[] =>
  sql.exec("SELECT kind, target, multiplier FROM boosts WHERE guild_id = ? ORDER BY kind DESC, multiplier DESC, target", guild).toArray();

/** A multiplier of 1 takes the boost away. Returns false if the list is full. */
export function setBoost(sql: Sql, guild: string, kind: Boost["kind"], target: string, multiplier: number): boolean {
  const list = boosts(sql, guild);
  if (multiplier <= 1) sql.exec("DELETE FROM boosts WHERE guild_id = ? AND target = ?", guild, target);
  else if (list.length >= MAX_BOOSTS && !list.some((b) => b.target === target)) return false;
  else sql.exec("INSERT OR REPLACE INTO boosts VALUES (?, ?, ?, ?)", guild, kind, target, multiplier);
  return true;
}

export const settings = (sql: Sql, guild: string): { enabled: number; channel_id: string | null } =>
  sql.exec("SELECT enabled, channel_id FROM settings WHERE guild_id = ?", guild).toArray()[0] ?? { enabled: 0, channel_id: null };

/** Gives 15-25 XP at most once a minute per member, times the biggest boost that applies. Returns true when it queued a level-up. */
export function addMessage(sql: Sql, guild: string, user: string, channel: string, now = Date.now(), random = Math.random(), roles: string[] = []): boolean {
  const cfg = settings(sql, guild);
  if (!cfg.enabled) return false;
  const row = sql.exec("SELECT xp, last FROM xp WHERE guild_id = ? AND user_id = ?", guild, user).toArray()[0];
  if (row && now - row.last < 60_000) return false;
  const before = row?.xp ?? 0;
  // Boosts don't stack, so two roles and a busy channel can't multiply into something silly.
  const boost = Math.max(1, ...boosts(sql, guild).filter((b) => (b.kind === "role" ? roles.includes(b.target) : b.target === channel)).map((b) => b.multiplier));
  const after = before + Math.round((15 + Math.floor(random * 11)) * boost);
  sql.exec("INSERT INTO xp VALUES (?, ?, ?, ?) ON CONFLICT (guild_id, user_id) DO UPDATE SET xp = excluded.xp, last = excluded.last", guild, user, after, now);
  const level = levelFor(after).level;
  const levelled = level > levelFor(before).level;
  if (levelled) {
    sql.exec("INSERT INTO pending (guild_id, user_id, level, channel_id) VALUES (?, ?, ?, ?)", guild, user, level, cfg.channel_id ?? channel);
  }
  return levelled;
}

export function rank(sql: Sql, guild: string, user: string) {
  const xp: number = sql.exec("SELECT xp FROM xp WHERE guild_id = ? AND user_id = ?", guild, user).toArray()[0]?.xp ?? 0;
  const place: number = sql.exec("SELECT COUNT(*) AS n FROM xp WHERE guild_id = ? AND xp > ?", guild, xp).toArray()[0].n + 1;
  return { xp, place, ...levelFor(xp) };
}

export function leaderboard(sql: Sql, guild: string, offset = 0, limit = 5): { rows: { user_id: string; xp: number }[]; total: number } {
  const rows = sql.exec("SELECT user_id, xp FROM xp WHERE guild_id = ? ORDER BY xp DESC, user_id LIMIT ? OFFSET ?", guild, limit, offset).toArray();
  const total: number = sql.exec("SELECT COUNT(*) AS n FROM xp WHERE guild_id = ?", guild).toArray()[0].n;
  return { rows, total };
}

export function setXp(sql: Sql, guild: string, user: string, xp: number): void {
  sql.exec("INSERT INTO xp VALUES (?, ?, ?, 0) ON CONFLICT (guild_id, user_id) DO UPDATE SET xp = excluded.xp", guild, user, xp);
}

/** Adds to (or takes from) a member's XP, never going below zero. */
export function changeXp(sql: Sql, guild: string, user: string, by: number): number {
  const before: number = sql.exec("SELECT xp FROM xp WHERE guild_id = ? AND user_id = ?", guild, user).toArray()[0]?.xp ?? 0;
  const after = Math.min(Math.max(before + by, 0), 100_000_000);
  setXp(sql, guild, user, after);
  return after;
}

/** Wipes everyone's XP. Settings and level roles stay. */
export function resetXp(sql: Sql, guild: string): void {
  sql.exec("DELETE FROM xp WHERE guild_id = ?", guild);
  sql.exec("DELETE FROM pending WHERE guild_id = ?", guild);
}

export function configure(sql: Sql, guild: string, change: { enabled?: boolean; channel?: string | null }): void {
  const cfg = settings(sql, guild);
  const enabled = change.enabled === undefined ? cfg.enabled : Number(change.enabled);
  const channel = change.channel === undefined ? cfg.channel_id : change.channel;
  sql.exec("INSERT OR REPLACE INTO settings VALUES (?, ?, ?)", guild, enabled, channel);
}

export const rewards = (sql: Sql, guild: string): { level: number; role_id: string }[] =>
  sql.exec("SELECT level, role_id FROM rewards WHERE guild_id = ? ORDER BY level", guild).toArray();

export function setReward(sql: Sql, guild: string, level: number, role: string | null): void {
  if (role) sql.exec("INSERT OR REPLACE INTO rewards VALUES (?, ?, ?)", guild, level, role);
  else sql.exec("DELETE FROM rewards WHERE guild_id = ? AND level = ?", guild, level);
}
