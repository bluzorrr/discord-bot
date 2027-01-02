/** /lockdown start and end: stops members talking in every public channel, then puts things back. Administrators only. */
import { type Env, type Interaction, type Result, api, defer, embeds, has, note, ok, no, reply, optionMap } from "./discord.ts";
import { logCase } from "./moderation.ts";
import { gateway } from "./leveling.ts";

const ADMIN = 1n << 3n, VIEW = 1n << 10n, SEND = 1n << 11n, MANAGE_ROLES = 1n << 28n;
/** What a lockdown takes away: sending, and starting or talking in threads. */
const BITS = SEND | (1n << 35n) | (1n << 36n) | (1n << 38n);
const TEXT_TYPES = [0, 2, 5, 13, 15, 16];
const BATCH = 5;

interface Overwrite { id: string; type?: number; allow: string; deny: string }
interface Channel { id: string; type: number; permission_overwrites?: Overwrite[] }
export interface Target { channel: string; role: string; allow: string; deny: string; had: boolean }

const apply = (bits: bigint, o?: Overwrite) => (o ? (bits & ~BigInt(o.deny)) | BigInt(o.allow) : bits);

/** The channel overwrites to change: wherever everyone, or the member role, can talk now. */
export function targets(guild: string, channels: Channel[], roles: { id: string; permissions: string }[], memberRole?: string): Target[] {
  const base = (id: string) => BigInt(roles.find((r) => r.id === id)?.permissions ?? "0");
  const found: Target[] = [];
  for (const c of channels.filter((c) => TEXT_TYPES.includes(c.type))) {
    const of = (id: string) => c.permission_overwrites?.find((o) => o.id === id);
    const everyone = apply(base(guild), of(guild));
    for (const role of [guild, ...(memberRole && memberRole !== guild ? [memberRole] : [])]) {
      const can = role === guild ? everyone : apply(everyone | base(role), of(role));
      if (!(can & VIEW) || !(can & SEND)) continue;
      const old = of(role);
      found.push({ channel: c.id, role, allow: old?.allow ?? "0", deny: old?.deny ?? "0", had: !!old });
    }
  }
  return found;
}

export function createLockdownTables(sql: SqlStorage): void {
  sql.exec("CREATE TABLE IF NOT EXISTS lockdowns (guild_id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, ending INTEGER NOT NULL, done INTEGER NOT NULL, failed INTEGER NOT NULL)");
  sql.exec("CREATE TABLE IF NOT EXISTS lockdown_saved (guild_id TEXT, channel_id TEXT, role_id TEXT, allow TEXT, deny TEXT, had INTEGER, PRIMARY KEY (guild_id, channel_id, role_id))");
  sql.exec("CREATE TABLE IF NOT EXISTS lockdown_queue (id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT, channel_id TEXT, role_id TEXT)");
}

const enqueue = (sql: SqlStorage, guild: string) =>
  sql.exec("INSERT INTO lockdown_queue (guild_id, channel_id, role_id) SELECT guild_id, channel_id, role_id FROM lockdown_saved WHERE guild_id = ?", guild);

export function startLockdown(sql: SqlStorage, guild: string, report: string, list: Target[]): "ok" | "already" {
  if (sql.exec("SELECT 1 FROM lockdowns WHERE guild_id = ?", guild).toArray().length) return "already";
  sql.exec("INSERT INTO lockdowns (guild_id, channel_id, ending, done, failed) VALUES (?, ?, 0, 0, 0)", guild, report);
  for (const t of list) sql.exec("INSERT INTO lockdown_saved (guild_id, channel_id, role_id, allow, deny, had) VALUES (?, ?, ?, ?, ?, ?)", guild, t.channel, t.role, t.allow, t.deny, t.had ? 1 : 0);
  enqueue(sql, guild);
  return "ok";
}

export function endLockdown(sql: SqlStorage, guild: string, report: string): "ok" | "none" {
  if (!sql.exec("SELECT 1 FROM lockdowns WHERE guild_id = ?", guild).toArray().length) return "none";
  sql.exec("UPDATE lockdowns SET ending = 1, done = 0, failed = 0, channel_id = ? WHERE guild_id = ?", report, guild);
  sql.exec("DELETE FROM lockdown_queue WHERE guild_id = ?", guild); // anything not yet locked stays as it is
  enqueue(sql, guild);
  return "ok";
}

interface Job { id: number; guild_id: string; channel_id: string; role_id: string; allow: string; deny: string; had: number; ending: number }

async function change(env: Env, job: Job): Promise<void> {
  const channel = await api<Channel>(env, "GET", `/channels/${job.channel_id}`);
  const now = channel.permission_overwrites?.find((o) => o.id === job.role_id);
  let allow = BigInt(now?.allow ?? "0"), deny = BigInt(now?.deny ?? "0");
  // Only the bits a lockdown touches are changed, so other edits made meanwhile survive.
  if (job.ending) {
    allow = (allow & ~BITS) | (BigInt(job.allow) & BITS);
    deny = (deny & ~BITS) | (BigInt(job.deny) & BITS);
  } else {
    allow &= ~BITS;
    deny |= BITS;
  }
  const path = `/channels/${job.channel_id}/permissions/${job.role_id}`;
  const why = job.ending ? "Lockdown ended" : "Lockdown";
  if (job.ending && !job.had && !allow && !deny) {
    if (now) await api(env, "DELETE", path, undefined, why);
  } else await api(env, "PUT", path, { type: 0, allow: String(allow), deny: String(deny) }, why);
}

/** Works through the queue a few channels at a time. Returns true if more is left. */
export async function runLockdowns(env: Env, sql: SqlStorage): Promise<boolean> {
  const jobs = sql.exec(
    "SELECT q.id, q.guild_id, q.channel_id, q.role_id, s.allow, s.deny, s.had, l.ending FROM lockdown_queue q JOIN lockdown_saved s USING (guild_id, channel_id, role_id) JOIN lockdowns l USING (guild_id) ORDER BY q.id LIMIT ?", BATCH)
    .toArray() as unknown as Job[];
  for (const job of jobs) {
    sql.exec("DELETE FROM lockdown_queue WHERE id = ?", job.id);
    const worked = await change(env, job).then(() => true, (err) => (console.error(err), false));
    sql.exec(`UPDATE lockdowns SET ${worked ? "done" : "failed"} = ${worked ? "done" : "failed"} + 1 WHERE guild_id = ?`, job.guild_id);
  }
  for (const guild of new Set(jobs.map((j) => j.guild_id))) {
    if (sql.exec("SELECT 1 FROM lockdown_queue WHERE guild_id = ? LIMIT 1", guild).toArray().length) continue;
    const l = sql.exec("SELECT * FROM lockdowns WHERE guild_id = ?", guild).toArray()[0] as unknown as { channel_id: string; ending: number; done: number; failed: number };
    if (l.ending) {
      sql.exec("DELETE FROM lockdown_saved WHERE guild_id = ?", guild);
      sql.exec("DELETE FROM lockdowns WHERE guild_id = ?", guild);
    }
    const failed = l.failed ? ` I couldn't change ${l.failed}; check those by hand and that my role has Manage Roles.` : "";
    await api(env, "POST", `/channels/${l.channel_id}/messages`, { embeds: embeds(note(`${l.ending ? "**Lockdown ended.** Channels are back to how they were." : "**Lockdown in place.**"}${failed}`)), allowed_mentions: { parse: [] } })
      .catch((err) => console.error(err)); // it may be a channel I can no longer talk in
  }
  return sql.exec("SELECT 1 FROM lockdown_queue LIMIT 1").toArray().length > 0;
}

export function lockdownCommand(env: Env, ctx: ExecutionContext, i: Interaction): Response | Promise<Response> {
  if (!has(env, i, ADMIN)) return reply("Only administrators can use that.");
  const sub = i.data!.options![0];
  const guild = i.guild_id!, channel = i.channel_id!;
  const o = optionMap(sub.options);
  return defer(env, ctx, i, async (): Promise<Result> => {
    const finish = async (result: Result) => {
      await logCase(env, i, result, o.reason);
      return result;
    };
    if (sub.name === "end") {
      if ((await gateway(env).lockdownEnd(guild, channel)) === "none") return no("There's no lockdown to end.");
      return finish(ok("Ending the lockdown. Channels are being put back."));
    }
    const [channels, roles, me] = await Promise.all([
      api<Channel[]>(env, "GET", `/guilds/${guild}/channels`),
      api<{ id: string; permissions: string }[]>(env, "GET", `/guilds/${guild}/roles`),
      api<{ roles: string[] }>(env, "GET", `/guilds/${guild}/members/${env.DISCORD_APPLICATION_ID}`),
    ]);
    const mine = roles.filter((r) => r.id === guild || me.roles.includes(r.id)).reduce((all, r) => all | BigInt(r.permissions), 0n);
    if (!(mine & ADMIN) && (mine & (MANAGE_ROLES | BITS)) !== (MANAGE_ROLES | BITS)) {
      return no("I need Manage Roles, Send Messages and the thread permissions to lock channels.");
    }
    const list = targets(guild, channels, roles, o.role);
    if (!list.length) return no("I found no channels members can talk in. If your server has a member role, add it with the `role` option.");
    if ((await gateway(env).lockdownStart(guild, channel, list)) === "already") return no("A lockdown is already on. Use `/lockdown end` first.");
    const count = new Set(list.map((t) => t.channel)).size;
    return finish(ok(`**Lockdown started.** Locking ${count} channel${count === 1 ? "" : "s"}.${o.reason ? `\n**Reason:** ${o.reason}` : ""}`));
  });
}
