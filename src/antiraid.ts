/** Anti-raid: too many joins too quickly starts raid mode. Off until switched on in the web dashboard. */
import { type Env, api, embeds, note } from "./discord.ts";

export const RAID_ACTIONS = { timeout: "Time them out for 24 hours", kick: "Kick them", ban: "Ban them", alert: "Only alert the staff" } as const;
export type RaidAction = keyof typeof RAID_ACTIONS;
export interface RaidConfig {
  enabled: boolean; joins: number; seconds: number; days: number; action: RaidAction; minutes: number; pause: boolean;
  channel: string | null; ping: string | null;
}
export const RAID_DEFAULTS: RaidConfig = { enabled: false, joins: 8, seconds: 10, days: 0, action: "timeout", minutes: 10, pause: true, channel: null, ping: null };

const BATCH = 5; // members handled per wake-up, to stay within request limits
const LONGEST_WINDOW = 120_000;

export function createRaidTables(sql: SqlStorage): void {
  sql.exec("CREATE TABLE IF NOT EXISTS antiraid (guild_id TEXT PRIMARY KEY, data TEXT NOT NULL)");
  sql.exec("CREATE TABLE IF NOT EXISTS raid_joins (guild_id TEXT, user_id TEXT, at INTEGER, PRIMARY KEY (guild_id, user_id))");
  sql.exec("CREATE TABLE IF NOT EXISTS raids (guild_id TEXT PRIMARY KEY, until INTEGER NOT NULL, handled INTEGER NOT NULL, failed INTEGER NOT NULL, announced INTEGER NOT NULL, paused INTEGER NOT NULL)");
  sql.exec("CREATE TABLE IF NOT EXISTS raid_queue (id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT, user_id TEXT)");
}

export function raidConfig(sql: SqlStorage, guild: string): RaidConfig {
  const row = sql.exec("SELECT data FROM antiraid WHERE guild_id = ?", guild).toArray()[0];
  return { ...RAID_DEFAULTS, ...(row && JSON.parse(row.data as string)) };
}

export function setRaidConfig(sql: SqlStorage, guild: string, config: RaidConfig): void {
  sql.exec("INSERT OR REPLACE INTO antiraid (guild_id, data) VALUES (?, ?)", guild, JSON.stringify(config));
  if (config.enabled) return;
  // Switching off stops a raid that is being handled.
  for (const table of ["raids", "raid_queue", "raid_joins"]) sql.exec(`DELETE FROM ${table} WHERE guild_id = ?`, guild);
}

const createdAt = (id: string) => Number(BigInt(id) >> 22n) + 1420070400000;

/** Counts a join. `hold` means the newcomer shouldn't get join roles or a welcome; `work` that something was queued. */
export function watchJoin(sql: SqlStorage, guild: string, user: string, now = Date.now()): { hold: boolean; work: boolean } {
  const none = { hold: false, work: false };
  const config = raidConfig(sql, guild);
  if (!config.enabled || (config.days > 0 && now - createdAt(user) > config.days * 86400_000)) return none;
  const hold = config.action !== "alert";
  const until = now + config.minutes * 60_000;
  const act = (id: string) => { if (hold) sql.exec("INSERT INTO raid_queue (guild_id, user_id) VALUES (?, ?)", guild, id); };

  if (sql.exec("SELECT 1 FROM raids WHERE guild_id = ? AND until > ?", guild, now).toArray().length) {
    sql.exec("UPDATE raids SET until = ?, handled = handled + 1 WHERE guild_id = ?", until, guild); // it lasts while they keep coming
    act(user);
    return { hold, work: hold };
  }
  sql.exec("INSERT OR REPLACE INTO raid_joins (guild_id, user_id, at) VALUES (?, ?, ?)", guild, user, now);
  sql.exec("DELETE FROM raid_joins WHERE guild_id = ? AND at < ?", guild, now - config.seconds * 1000);
  const recent = sql.exec("SELECT user_id FROM raid_joins WHERE guild_id = ?", guild).toArray();
  if (recent.length < config.joins) return none;
  sql.exec("INSERT OR REPLACE INTO raids (guild_id, until, handled, failed, announced, paused) VALUES (?, ?, ?, 0, 0, 0)", guild, until, recent.length);
  sql.exec("DELETE FROM raid_joins WHERE guild_id = ?", guild);
  for (const r of recent) act(r.user_id as string);
  return { hold, work: true };
}

async function punish(env: Env, guild: string, user: string, action: RaidAction): Promise<void> {
  if (action === "timeout") await api(env, "PATCH", `/guilds/${guild}/members/${user}`, { communication_disabled_until: new Date(Date.now() + 86400_000).toISOString() }, "Anti-raid");
  else if (action === "kick") await api(env, "DELETE", `/guilds/${guild}/members/${user}`, undefined, "Anti-raid");
  else if (action === "ban") await api(env, "PUT", `/guilds/${guild}/bans/${user}`, { delete_message_seconds: 3600 }, "Anti-raid");
}

async function alert(env: Env, config: RaidConfig, text: string, ping: boolean): Promise<void> {
  if (!config.channel) return;
  const role = ping ? config.ping : null;
  await api(env, "POST", `/channels/${config.channel}/messages`, {
    ...(role && { content: `<@&${role}>` }), embeds: embeds(note(text)), allowed_mentions: { parse: [], ...(role && { roles: [role] }) },
  }).catch((err) => console.error(err));
}

interface Raid { guild_id: string; until: number; handled: number; failed: number; announced: number; paused: number }

/** Announces, pauses invites, handles the queue and ends raids. Returns when to come back, in milliseconds, or null. */
export async function runRaids(env: Env, sql: SqlStorage): Promise<number | null> {
  sql.exec("DELETE FROM raid_joins WHERE at < ?", Date.now() - LONGEST_WINDOW);
  const raids = sql.exec("SELECT * FROM raids").toArray() as unknown as Raid[];
  for (const raid of raids) {
    const guild = raid.guild_id;
    const config = raidConfig(sql, guild);
    // Invites stay paused for as long as the raid lasts.
    if (config.pause && raid.until > Date.now() && raid.until - raid.paused > 60_000) {
      sql.exec("UPDATE raids SET paused = ? WHERE guild_id = ?", raid.until, guild);
      await api(env, "PUT", `/guilds/${guild}/incident-actions`, { invites_disabled_until: new Date(raid.until).toISOString() }, "Anti-raid").catch((err) => console.error(err));
    }
    if (!raid.announced) {
      sql.exec("UPDATE raids SET announced = 1 WHERE guild_id = ?", guild);
      await alert(env, config, `**Possible raid.** ${raid.handled} accounts joined within ${config.seconds} seconds.\nAction: **${RAID_ACTIONS[config.action]}**.${config.pause ? "\nInvites are paused." : ""}\nRaid mode ends <t:${Math.floor(raid.until / 1000)}:R> if the joins stop.`, true);
    }
  }

  const queued = sql.exec("SELECT * FROM raid_queue ORDER BY id LIMIT ?", BATCH).toArray() as unknown as { id: number; guild_id: string; user_id: string }[];
  for (const q of queued) {
    sql.exec("DELETE FROM raid_queue WHERE id = ?", q.id);
    await punish(env, q.guild_id, q.user_id, raidConfig(sql, q.guild_id).action).catch((err) => {
      console.error(err);
      sql.exec("UPDATE raids SET failed = failed + 1 WHERE guild_id = ?", q.guild_id);
    });
  }

  let next: number | null = null;
  for (const raid of sql.exec("SELECT * FROM raids").toArray() as unknown as Raid[]) {
    const waiting = sql.exec("SELECT 1 FROM raid_queue WHERE guild_id = ? LIMIT 1", raid.guild_id).toArray().length > 0;
    if (!waiting && raid.until <= Date.now()) {
      sql.exec("DELETE FROM raids WHERE guild_id = ?", raid.guild_id);
      await alert(env, raidConfig(sql, raid.guild_id), `**Raid mode is over.** ${raid.handled} account${raid.handled === 1 ? "" : "s"} joined during it.${raid.failed ? `\nI couldn't act on ${raid.failed}. Check my permissions and role position.` : ""}`, false);
      continue;
    }
    const at = waiting ? Date.now() + 1500 : raid.until;
    next = next === null ? at : Math.min(next, at);
  }
  return next;
}
