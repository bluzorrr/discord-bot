import { type Env, type Interaction, api, reply, verify } from "./discord.ts";
import { moderationCommand, isModCommand } from "./moderation.ts";
import { levelingCommand, gateway } from "./leveling.ts";
import { commands } from "./commands.ts";

export { Gateway } from "./gateway.ts";

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    // Visit /register once after commands change. It only ever sends the fixed list.
    if (req.method === "GET" && url.pathname === "/register") {
      try {
        await api(env, "PUT", `/applications/${env.DISCORD_APPLICATION_ID}/commands`, commands);
        await gateway(env).ensure();
        return new Response("Commands registered.");
      } catch (err) {
        console.error(err);
        return new Response("Registration failed. Check the secrets and the Worker logs.", { status: 500 });
      }
    }
    if (req.method !== "POST") return new Response("Bot is running.");

    const body = await req.text();
    if (!(await verify(req, body, env.DISCORD_PUBLIC_KEY))) return new Response("Bad signature", { status: 401 });
    const i = JSON.parse(body) as Interaction;
    if (i.type === 1) return Response.json({ type: 1 });
    if (i.type !== 2) return reply("That button belongs to an old version of the bot.");
    if (!i.guild_id || !i.member) return reply("Use this inside a server.");

    const name = i.data!.name;
    if (isModCommand(name)) return moderationCommand(env, ctx, i);
    if (["rank", "leaderboard", "levels", "levelrole"].includes(name)) return levelingCommand(env, ctx, i);
    if (name === "help") return reply(commands.map((c) => `/${c.name}: ${c.description}`).join("\n"), "plain");
    return reply("Unknown command.");
  },

  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    await gateway(env).ensure();
  },
};
