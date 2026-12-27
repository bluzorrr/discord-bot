import { type Env, type Interaction, api, reply, verify } from "./discord.ts";
import { modulesCommand } from "./modules.ts";
import { setupCommand, panelCommand, openTicket, claimTicket, closeTicket, oncallCommand, memberCommand, unclaimTicket, renameTicket } from "./tickets.ts";
import { panelsCommand, pickPanel, welcomeForm, submitForm } from "./panels.ts";
import { commands } from "./commands.ts";

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    // Visit /register once to publish the slash commands. It only ever sends the fixed list above.
    if (req.method === "GET" && url.pathname === "/register") {
      try {
        await api(env, "PUT", `/applications/${env.DISCORD_APPLICATION_ID}/commands`, commands);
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
    if (!i.guild_id || !i.member) return reply("Use this inside a server.");

    if (i.type === 2) {
      if (i.data!.name === "panels") return panelsCommand(env, i);
      if (i.data!.name === "setup") return setupCommand(env, ctx, i);
      if (i.data!.name === "panel") return panelCommand(env, ctx, i);
      if (i.data!.name === "modules") return modulesCommand(env, i);
      if (i.data!.name === "oncall") return oncallCommand(env, ctx, i);
      if (i.data!.name === "add" || i.data!.name === "remove") return memberCommand(env, ctx, i);
      if (i.data!.name === "claim") return claimTicket(env, i);
      if (i.data!.name === "unclaim") return unclaimTicket(env, i);
      if (i.data!.name === "close") return closeTicket(env, ctx, i);
      if (i.data!.name === "rename") return renameTicket(env, ctx, i);
      if (i.data!.name === "help") return reply(commands.map((c) => `/${c.name}: ${c.description}`).join("\n"));
    }
    if (i.type === 3) {
      if (i.data!.custom_id === "panels:pick") return pickPanel(env, i);
      if (i.data!.custom_id === "panels:welcome") return welcomeForm(env, i);
      if (i.data!.custom_id === "ticket:open") return openTicket(env, ctx, i);
      if (i.data!.custom_id === "ticket:claim") return claimTicket(env, i);
      if (i.data!.custom_id === "ticket:close") return closeTicket(env, ctx, i);
    }
    if (i.type === 5) return submitForm(env, ctx, i);
    return reply("Unknown command.");
  },
};
