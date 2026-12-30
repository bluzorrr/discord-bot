/** Command modules a server can switch off from the web dashboard. */
import type { Env } from "./discord.ts";
import { catalog } from "./commands.ts";

export const SWITCHABLE = ["Moderation", "Roles", "Giveaways", "Honeypot", "Autoresponder"];
/** Commands with a switch of their own, whatever module they are listed under. */
const OWN: Record<string, string> = { honeypot: "Honeypot", autoresponder: "Autoresponder" };
export const OFF_MESSAGE = "That module is switched off in this server. It can be turned back on in the web dashboard.";

export async function isOff(env: Env, guild: string, command: string): Promise<boolean> {
  const module = OWN[command] ?? catalog.find((c) => c.name === command)?.module;
  if (!module || !SWITCHABLE.includes(module)) return false;
  return !!(await env.DB.prepare("SELECT 1 FROM disabled_modules WHERE guild_id = ? AND module = ?").bind(guild, module).first());
}

export const offModules = async (env: Env, guild: string): Promise<Set<string>> =>
  new Set((await env.DB.prepare("SELECT module FROM disabled_modules WHERE guild_id = ?").bind(guild).all<{ module: string }>()).results.map((r) => r.module));

export async function switchModule(env: Env, guild: string, module: string, on: boolean): Promise<void> {
  const sql = on ? "DELETE FROM disabled_modules WHERE guild_id = ? AND module = ?" : "INSERT OR IGNORE INTO disabled_modules (guild_id, module) VALUES (?, ?)";
  await env.DB.prepare(sql).bind(guild, module).run();
}
