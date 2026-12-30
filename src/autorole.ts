/** Roles given to members as they join. Chosen in the web dashboard; the Gateway calls this. */
import { type Env, api, DANGEROUS } from "./discord.ts";

export async function giveJoinRoles(env: Env, guild: string, user: string): Promise<void> {
  const { results } = await env.DB.prepare(
    "SELECT role_id FROM autoroles WHERE guild_id = ?1 AND NOT EXISTS (SELECT 1 FROM disabled_modules WHERE guild_id = ?1 AND module = 'Roles') AND NOT EXISTS (SELECT 1 FROM jailed WHERE guild_id = ?1 AND user_id = ?2)")
    .bind(guild, user).all<{ role_id: string }>();
  if (!results.length) return;
  // Checked again now: a role may have gained permissions since it was chosen.
  const { roles } = await api<{ roles: { id: string; permissions: string; managed: boolean }[] }>(env, "GET", `/guilds/${guild}`);
  for (const { role_id } of results) {
    if (!roles.some((r) => r.id === role_id && !r.managed && (BigInt(r.permissions) & DANGEROUS) === 0n)) continue;
    await api(env, "PUT", `/guilds/${guild}/members/${user}/roles/${role_id}`, undefined, "Auto-role").catch((err) => console.error(err));
  }
}
