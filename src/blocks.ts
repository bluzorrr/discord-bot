/** Who and where is shut out of giveaways, XP and applications. Lives in the Durable Object, which checks it on every message. */
type Sql = { exec(query: string, ...bindings: unknown[]): { toArray(): any[] } };

export const AREAS = ["giveaways", "leveling", "applications"] as const;
export type Area = (typeof AREAS)[number];
export type BlockKind = "user" | "role" | "channel";
export interface Block { kind: BlockKind; target: string }

/** Per area, so the list always fits on one page. */
export const MAX_BLOCKS = 50;

export function createBlockTables(sql: Sql): void {
  sql.exec("CREATE TABLE IF NOT EXISTS blocks (guild_id TEXT, area TEXT, kind TEXT, target TEXT, PRIMARY KEY (guild_id, area, target))");
  // The giveaway blacklist used to have a table of its own.
  sql.exec("CREATE TABLE IF NOT EXISTS blacklist (guild_id TEXT, kind TEXT, target TEXT, PRIMARY KEY (guild_id, target))");
  sql.exec("INSERT OR IGNORE INTO blocks SELECT guild_id, 'giveaways', kind, target FROM blacklist");
  sql.exec("DELETE FROM blacklist");
}

export const blocks = (sql: Sql, guild: string, area: Area): Block[] =>
  sql.exec("SELECT kind, target FROM blocks WHERE guild_id = ? AND area = ? ORDER BY kind, target", guild, area).toArray();

/** Leave out whatever doesn't apply: a draw has no channel. */
export const blocked = (sql: Sql, guild: string, area: Area, who: { user?: string; roles?: string[]; channel?: string }): boolean =>
  blocks(sql, guild, area).some((b) =>
    b.kind === "user" ? b.target === who.user : b.kind === "role" ? !!who.roles?.includes(b.target) : b.target === who.channel);

/** Returns false if nothing changed: already there, not there, or the list is full. */
export function setBlock(sql: Sql, guild: string, area: Area, kind: BlockKind, target: string, on: boolean): boolean {
  const list = blocks(sql, guild, area);
  if (list.some((b) => b.target === target) === on || (on && list.length >= MAX_BLOCKS)) return false;
  if (on) sql.exec("INSERT INTO blocks VALUES (?, ?, ?, ?)", guild, area, kind, target);
  else sql.exec("DELETE FROM blocks WHERE guild_id = ? AND area = ? AND target = ?", guild, area, target);
  return true;
}

export const mention = (b: Block): string => (b.kind === "role" ? `<@&${b.target}>` : b.kind === "channel" ? `<#${b.target}>` : `<@${b.target}>`);
