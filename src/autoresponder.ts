/** Automatic replies to words or phrases. The Gateway spots them and calls respond(). */
import { type Env, type Interaction, type User, api, reply, has, optionMap, PERM } from "./discord.ts";
import { compose, filler, server } from "./messages.ts";
import { gateway } from "./leveling.ts";

export interface Responder { guild_id: string; trigger: string; response: string; mode: "exact" | "contains" | "starts" | "inside" }

const MAX = 50;
const tidy = (text: unknown) => String(text ?? "").trim().toLowerCase();

/** Whether a message sets off a trigger. "contains" wants whole words, so "hi" isn't found inside "this". */
export function matches(r: Responder, content: string): boolean {
  const said = tidy(content);
  if (r.mode === "inside") return said.includes(r.trigger);
  if (r.mode === "exact") return said === r.trigger;
  if (r.mode === "starts") return said === r.trigger || said.startsWith(`${r.trigger} `);
  const safe = r.trigger.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}_])${safe}(?![\\p{L}\\p{N}_])`, "u").test(said);
}

export async function autoresponderCommand(env: Env, _ctx: ExecutionContext, i: Interaction): Promise<Response> {
  if (!has(env, i, PERM.MANAGE_GUILD)) return reply("You need the Manage Server permission.");
  const guild = i.guild_id!;
  const sub = i.data!.options![0];
  const o = optionMap(sub.options);
  const trigger = tidy(o.trigger);
  if (sub.name === "list") {
    const { results } = await env.DB.prepare("SELECT * FROM responders WHERE guild_id = ? ORDER BY trigger").bind(guild).all<Responder>();
    const lines = results.map((r) => `\`${r.trigger}\` (${r.mode}): ${r.response.replace(/\s+/g, " ").slice(0, 60)}`);
    return reply(lines.join("\n") || "No autoresponders yet. Add one with `/autoresponder add`.", "plain");
  }
  if (sub.name === "remove") {
    const { meta } = await env.DB.prepare("DELETE FROM responders WHERE guild_id = ? AND trigger = ?").bind(guild, trigger).run();
    if (!meta.changes) return reply("There's no autoresponder for that.");
    await gateway(env).watchChanged();
    return reply("Removed it.", "success");
  }
  if (!trigger || !String(o.response ?? "").trim()) return reply("Give me both a trigger and a response.");
  const count = (await env.DB.prepare("SELECT COUNT(*) AS n FROM responders WHERE guild_id = ? AND trigger != ?").bind(guild, trigger).first<{ n: number }>())!.n;
  if (count >= MAX) return reply(`A server can have ${MAX} autoresponders.`);
  await env.DB.prepare("INSERT OR REPLACE INTO responders (guild_id, trigger, response, mode) VALUES (?, ?, ?, ?)")
    .bind(guild, trigger, o.response, o.match ?? "contains").run();
  await gateway(env).watchChanged();
  return reply(`I'll answer \`${trigger.replaceAll("`", "'")}\` from now on.`, "success");
}

export async function autoresponderAutocomplete(env: Env, i: Interaction): Promise<Response> {
  const sub = i.data!.options![0] as any;
  const typed = tidy(sub.options?.find((o: any) => o.focused)?.value);
  const rows = has(env, i, PERM.MANAGE_GUILD)
    ? (await env.DB.prepare("SELECT trigger FROM responders WHERE guild_id = ? ORDER BY trigger").bind(i.guild_id).all<{ trigger: string }>()).results
    : [];
  return Response.json({ type: 8, data: { choices: rows.filter((r) => r.trigger.includes(typed)).slice(0, 25).map((r) => ({ name: r.trigger, value: r.trigger })) } });
}

/** Sends one reply, filling in variables and any {embed:name}. */
export async function respond(env: Env, job: { guild_id: string; channel_id: string; message_id: string; user: User; response: string }): Promise<void> {
  const made = await compose(env, job.guild_id, job.response, filler(job.user, await server(env, job.guild_id)));
  if (!made.content && !made.embeds.length) return;
  await api(env, "POST", `/channels/${job.channel_id}/messages`, {
    content: made.content, embeds: made.embeds, components: made.components,
    message_reference: { message_id: job.message_id, fail_if_not_exists: false },
    allowed_mentions: { parse: [], users: [job.user.id], replied_user: false },
  });
}
