/** /rate: anyone can score the bot and leave feedback. One rating per person, shown out of 5. */
import { type Env, type Interaction, api, defer, reply, ok, note, send } from "./discord.ts";
import { gateway } from "./leveling.ts";

const AGAIN = 3600; // seconds before a rating can be changed, so feedback can't be used to flood the owner
const outOfFive = (score: number) => `${(score / 2).toFixed(1)}/5.0`;
const stars = (score: number) => `**${outOfFive(score)}**`;
const totals = async (env: Env) => (await env.DB.prepare("SELECT AVG(score) AS average, COUNT(*) AS n FROM ratings").first<{ average: number; n: number }>())!;

/** What the bot's status says; empty until someone has rated it. */
export async function ratingStatus(env: Env): Promise<string> {
  const { average, n } = await totals(env);
  return n ? `⭐| ${(average / 2).toFixed(1)}` : "";
}

export function rateForm(): Response {
  return Response.json({ type: 9, data: { custom_id: "rate:save", title: "Rate this bot", components: [
    { type: 18, label: "What would you rate this bot from 1 to 10?", component: { type: 21, custom_id: "score",
      options: Array.from({ length: 10 }, (_, n) => ({ value: String(10 - n), label: String(10 - n) })) } },
    { type: 18, label: "Feedback", description: "Only the bot's owner sees this", component: { type: 4, style: 2, custom_id: "feedback", max_length: 1000, required: false, placeholder: "What do you like? What should be better?" } },
  ] } });
}

export function rateSubmit(env: Env, ctx: ExecutionContext, i: Interaction): Response | Promise<Response> {
  const sent = Object.fromEntries((i.data!.components ?? []).map((c: any) => [c.component.custom_id, c.component.value]));
  const score = Number(sent.score);
  if (!Number.isInteger(score) || score < 1 || score > 10) return reply("Pick a number from 1 to 10.");
  const feedback = String(sent.feedback ?? "").trim();
  const user = i.member!.user.id;
  return defer(env, ctx, i, async () => {
    const time = Math.floor(Date.now() / 1000);
    const old = await env.DB.prepare("SELECT at FROM ratings WHERE user_id = ?").bind(user).first<{ at: number }>();
    if (old && time - old.at < AGAIN) return note(`You've just rated me. You can change it <t:${old.at + AGAIN}:R>.`);
    await env.DB.prepare("INSERT OR REPLACE INTO ratings (user_id, guild_id, score, feedback, at) VALUES (?, ?, ?, ?, ?)")
      .bind(user, i.guild_id, score, feedback, time).run();
    const all = await totals(env);
    await gateway(env).showRating().catch((err) => console.error(err));
    if (env.OWNER_ID) {
      // The rating is saved either way, so closed DMs don't matter to the person rating.
      try {
        const channel = await api<{ id: string }>(env, "POST", "/users/@me/channels", { recipient_id: env.OWNER_ID });
        await send(env, "POST", `/channels/${channel.id}/messages`, note(
          `New rating from <@${user}>: ${stars(score)}${feedback ? `\n**Feedback:** ${feedback}` : "\nNo feedback written."}`));
      } catch (err) {
        console.error(err);
      }
    }
    return ok(`Thanks! You rated me ${stars(score)}.\nAverage: ${stars(all.average)} from ${all.n} rating${all.n === 1 ? "" : "s"}.`);
  });
}
