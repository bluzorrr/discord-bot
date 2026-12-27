import { type Env, type Interaction, reply, isAdmin } from "./discord.ts";

export const MODULES = ["tickets"] as const;

export async function isEnabled(env: Env, guildId: string, name: string): Promise<boolean> {
  const row = await env.DB.prepare("SELECT enabled FROM modules WHERE guild_id = ? AND name = ?").bind(guildId, name).first<{ enabled: number }>();
  return row ? row.enabled === 1 : true;
}

export async function modulesCommand(env: Env, i: Interaction): Promise<Response> {
  if (!isAdmin(i)) return reply("You need the Manage Server permission.");
  const sub = i.data!.options![0];
  if (sub.name === "list") {
    const lines = await Promise.all(MODULES.map(async (m) => `${m}: ${(await isEnabled(env, i.guild_id!, m)) ? "on" : "off"}`));
    return reply(lines.join("\n"));
  }
  const name = sub.options![0].value!;
  const enabled = sub.name === "enable" ? 1 : 0;
  await env.DB.prepare("INSERT INTO modules (guild_id, name, enabled) VALUES (?, ?, ?) ON CONFLICT (guild_id, name) DO UPDATE SET enabled = excluded.enabled")
    .bind(i.guild_id, name, enabled).run();
  return reply(`${name} is now ${enabled ? "on" : "off"}.`);
}
