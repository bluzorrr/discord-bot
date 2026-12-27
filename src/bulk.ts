/** Bulk role jobs, run a few members at a time from the Durable Object's alarm. */
import { type Env, api, send, ok, no } from "./discord.ts";

type Sql = { exec(query: string, ...bindings: unknown[]): { toArray(): any[] } };
interface Job { guild_id: string; role_id: string; bots_only: number; channel_id: string; after: string; done: number; failed: number }

export const createJobs = (sql: Sql) =>
  sql.exec("CREATE TABLE IF NOT EXISTS jobs (guild_id TEXT PRIMARY KEY, role_id TEXT, bots_only INTEGER, channel_id TEXT, after TEXT, done INTEGER, failed INTEGER)");

export function startJob(sql: Sql, guild: string, role: string, botsOnly: boolean, channel: string): boolean {
  if (sql.exec("SELECT 1 FROM jobs WHERE guild_id = ?", guild).toArray().length) return false;
  sql.exec("INSERT INTO jobs VALUES (?, ?, ?, ?, '0', 0, 0)", guild, role, Number(botsOnly), channel);
  return true;
}

/** Works through one batch. Returns true while there is more to do. */
export async function runJob(env: Env, sql: Sql): Promise<boolean> {
  const job = sql.exec("SELECT * FROM jobs LIMIT 1").toArray()[0] as Job | undefined;
  if (!job) return false;
  const finish = async (result: ReturnType<typeof ok>) => {
    sql.exec("DELETE FROM jobs WHERE guild_id = ?", job.guild_id);
    await send(env, "POST", `/channels/${job.channel_id}/messages`, result).catch((err) => console.error(err));
  };

  let members: { user: { id: string; bot?: boolean }; roles: string[] }[];
  try {
    members = await api(env, "GET", `/guilds/${job.guild_id}/members?limit=1000&after=${job.after}`);
  } catch (err) {
    console.error(err);
    if (String(err).includes(": 403 ") || String(err).includes(": 404 ")) await finish(no("I can't list this server's members, so the role job stopped."));
    return true;
  }

  let { after, done, failed } = job;
  let changed = 0;
  let through = true;
  for (const m of members) {
    if (changed >= 10) { through = false; break; }
    if ((!job.bots_only || m.user.bot) && !m.roles.includes(job.role_id)) {
      try {
        await api(env, "PUT", `/guilds/${job.guild_id}/members/${m.user.id}/roles/${job.role_id}`);
        done++;
      } catch (err) {
        console.error(err);
        if (String(err).includes(": 429 ")) { through = false; break; } // retry this member next time
        failed++;
      }
      changed++;
    }
    after = m.user.id;
  }
  sql.exec("UPDATE jobs SET after = ?, done = ?, failed = ? WHERE guild_id = ?", after, done, failed, job.guild_id);
  if (through && members.length < 1000) {
    await finish(ok(`Done. Gave <@&${job.role_id}> to ${done} members${failed ? `, and ${failed} failed. Check that my role is above it` : ""}.`));
  }
  return sql.exec("SELECT 1 FROM jobs LIMIT 1").toArray().length > 0;
}
