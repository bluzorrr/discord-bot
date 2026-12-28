/** /imagelink: re-posts an image as the bot and hands back its Discord link. */
import { type Env, type Interaction, type Result, api, embeds, reply, has, no, optionMap } from "./discord.ts";

const ATTACH_FILES = 1n << 15n;
const TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
const LIMIT = 8 * 1024 * 1024;

export function imageLinkCommand(env: Env, ctx: ExecutionContext, i: Interaction): Response | Promise<Response> {
  // Posting through the bot must not get around a channel where the member can't post files.
  if (!has(env, i, ATTACH_FILES)) return reply("You need the Attach Files permission in this channel.");
  const file = i.data!.resolved?.attachments?.[optionMap(i.data!.options).file];
  const type = file?.content_type?.split(";")[0] ?? "";
  if (!file || !TYPES[type]) return reply("Attach a PNG, JPG, GIF or WebP image.");
  if ((file.size ?? 0) > LIMIT) return reply("That image is too big. The limit is 8 MB.");

  const hook = `/webhooks/${env.DISCORD_APPLICATION_ID}/${i.token}/messages/@original`;
  const show = (result: Result) => api(env, "PATCH", hook, { content: "", embeds: embeds(result), allowed_mentions: { parse: [] } });
  ctx.waitUntil((async () => {
    await new Promise((r) => setTimeout(r, 600)); // Discord must get the first answer before it can be edited
    try {
      const found = await fetch(file.url);
      if (!found.ok) throw new Error(`Download failed: ${found.status}`);
      const name = `image.${TYPES[type]}`;
      const form = new FormData();
      form.append("payload_json", JSON.stringify({ content: "", embeds: [], attachments: [{ id: 0, filename: name }] }));
      form.append("files[0]", new Blob([await found.arrayBuffer()], { type }), name);
      const sent = await api<{ attachments: { url: string }[] }>(env, "PATCH", hook, form);
      const url = sent.attachments[0].url;
      await api(env, "PATCH", hook, {
        content: `<a:clurkySuccess:1518311944468168945> **Please copy the link below for use.**\nNote: **do not** delete this message or channel, or the link may stop working.\n\n<${url}>\n\`\`\`\n${url}\n\`\`\``,
        allowed_mentions: { parse: [] },
      });
    } catch (err) {
      console.error(err);
      await show(no("I couldn't make a link for that image. Please try again.")).catch((e) => console.error(e));
    }
  })());
  return Response.json({ type: 4, data: { embeds: embeds({ kind: "loading", text: "Working on it..." }) } });
}
