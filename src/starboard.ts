/** Messages that collect enough of one reaction get copied to a starboard channel. */
import { type Env, type Interaction, api, reply, has, optionMap, PERM, V2 } from "./discord.ts";
import { gateway } from "./leveling.ts";

export interface Board { guild_id: string; channel_id: string; emoji: string; needed: number }
interface Message { id: string; content: string; author: { id: string }; attachments?: { url: string; content_type?: string }[]; embeds?: { image?: { url: string } }[]; reactions?: { count: number; emoji: { id: string | null; name: string } }[] }
interface Channel { type: number; nsfw?: boolean; parent_id?: string; permission_overwrites?: { id: string; deny: string }[] }

const VIEW = 1n << 10n;

/** `<:name:id>` is compared by ID, an ordinary emoji by itself. */
export const emojiKey = (text: string) => /^<a?:\w+:(\d{17,20})>$/.exec(text.trim())?.[1] ?? text.trim().replace(/\uFE0F/g, "");
export const sameEmoji = (board: Board, emoji: { id: string | null; name: string }) => emojiKey(board.emoji) === (emoji.id ?? emoji.name.replace(/\uFE0F/g, ""));

export async function starboardCommand(env: Env, _ctx: ExecutionContext, i: Interaction): Promise<Response> {
  if (!has(env, i, PERM.MANAGE_GUILD)) return reply("You need the Manage Server permission.");
  const sub = i.data!.options![0];
  const o = optionMap(sub.options);
  if (sub.name === "disable") {
    await env.DB.prepare("DELETE FROM starboards WHERE guild_id = ?").bind(i.guild_id).run();
    await gateway(env).watchChanged();
    return reply("The starboard is off.", "success");
  }
  if (sub.name === "allow" || sub.name === "remove") {
    const add = sub.name === "allow";
    const { meta } = await env.DB.prepare(add
      ? "INSERT OR IGNORE INTO star_channels (guild_id, channel_id) VALUES (?, ?)"
      : "DELETE FROM star_channels WHERE guild_id = ? AND channel_id = ?").bind(i.guild_id, o.channel).run();
    if (add) return reply(`<#${o.channel}> can reach the starboard. Only allowed channels count now.`, "success");
    if (!meta.changes) return reply(`<#${o.channel}> wasn't on the list.`);
    const left = (await allowed(env, i.guild_id!)).length;
    return reply(`Removed <#${o.channel}>.${left ? "" : " The list is empty, so every public channel counts again."}`, "success");
  }
  if (sub.name === "channels") {
    const list = await allowed(env, i.guild_id!);
    return reply(list.length ? `Only these can reach the starboard: ${list.map((c) => `<#${c}>`).join(", ")}` : "Every public channel can reach the starboard. Limit it with `/starboard allow`.", "plain");
  }
  const emoji = String(o.emoji ?? "⭐").trim();
  if (!/^<a?:\w+:\d{17,20}>$/.test(emoji) && (emoji.length > 16 || /[a-z\s]/i.test(emoji) || !/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(emoji))) {
    return reply("Give me one emoji, like ⭐ or a server emoji.");
  }
  const needed = Number(o.needed ?? 3);
  await env.DB.prepare("INSERT OR REPLACE INTO starboards (guild_id, channel_id, emoji, needed) VALUES (?, ?, ?, ?)").bind(i.guild_id, o.channel, emoji, needed).run();
  await gateway(env).watchChanged();
  return reply(`Messages with ${needed} ${emoji} will be posted in <#${o.channel}>. Make sure I can send there.`, "success");
}

/** The channels and categories that may reach the starboard. None listed means all of them. */
const allowed = async (env: Env, guild: string) =>
  (await env.DB.prepare("SELECT channel_id FROM star_channels WHERE guild_id = ?").bind(guild).all<{ channel_id: string }>()).results.map((r) => r.channel_id);

/** Only allowed channels that the whole server can read are copied, so a starboard can't leak a private one. */
async function open(env: Env, guild: string, id: string): Promise<boolean> {
  const list = await allowed(env, guild);
  let channel = await api<Channel>(env, "GET", `/channels/${id}`);
  if (channel.type === 12) return false; // private thread
  if (channel.type === 10 || channel.type === 11) channel = await api<Channel>(env, "GET", `/channels/${channel.parent_id}`);
  if (channel.nsfw) return false;
  // A thread counts with its channel, and a channel with its category.
  if (list.length && !(list.includes(id) || list.includes((channel as { id?: string }).id ?? id) || (channel.parent_id && list.includes(channel.parent_id)))) return false;
  const { roles } = await api<{ roles: { id: string; permissions: string }[] }>(env, "GET", `/guilds/${guild}`);
  if (!(BigInt(roles.find((r) => r.id === guild)?.permissions ?? "0") & VIEW)) {
    return false; // the server hides channels by default, so none counts as public
  }
  return !(BigInt(channel.permission_overwrites?.find((p) => p.id === guild)?.deny ?? "0") & VIEW);
}

/** Recounts one message and posts, updates or removes its copy. */
export async function star(env: Env, job: { guild_id: string; channel_id: string; message_id: string }): Promise<void> {
  const board = await env.DB.prepare("SELECT * FROM starboards WHERE guild_id = ?").bind(job.guild_id).first<Board>();
  if (!board || board.channel_id === job.channel_id) return;
  const post = await env.DB.prepare("SELECT post_id FROM stars WHERE message_id = ?").bind(job.message_id).first<{ post_id: string }>();
  const path = `/channels/${job.channel_id}/messages/${job.message_id}`;
  const message = await api<Message>(env, "GET", path);
  const reaction = message.reactions?.find((r) => sameEmoji(board, r.emoji));
  let count = 0;
  if (reaction && (reaction.count >= board.needed || post)) {
    // Your own reaction, and bots', don't count.
    const id = reaction.emoji.id ? `${reaction.emoji.name}:${reaction.emoji.id}` : reaction.emoji.name;
    const users = await api<{ id: string; bot?: boolean }[]>(env, "GET", `${path}/reactions/${encodeURIComponent(id)}?limit=100`);
    count = reaction.count - users.filter((u) => u.id === message.author.id || u.bot).length;
  }
  const remove = async () => {
    if (!post) return;
    await api(env, "DELETE", `/channels/${board.channel_id}/messages/${post.post_id}`).catch((err) => console.error(err));
    await env.DB.prepare("DELETE FROM stars WHERE message_id = ?").bind(job.message_id).run();
  };
  if (count < board.needed || !(await open(env, job.guild_id, job.channel_id))) return remove();

  const image = message.attachments?.find((a) => a.content_type?.startsWith("image/"))?.url ?? message.embeds?.find((e) => e.image)?.image!.url;
  const body = {
    flags: V2, allowed_mentions: { parse: [] },
    components: [{ type: 17, accent_color: 0xf5b301, components: [
      { type: 10, content: `${board.emoji} **${count}** • <#${job.channel_id}> • <@${message.author.id}>` },
      ...(message.content ? [{ type: 10, content: message.content.slice(0, 3000) }] : []),
      ...(image ? [{ type: 12, items: [{ media: { url: image } }] }] : []),
      { type: 1, components: [{ type: 2, style: 5, label: "Jump to message", url: `https://discord.com/channels/${job.guild_id}/${job.channel_id}/${job.message_id}` }] },
    ] }],
  };
  if (post) {
    try {
      await api(env, "PATCH", `/channels/${board.channel_id}/messages/${post.post_id}`, body);
      return;
    } catch (err) {
      if (!String(err).includes(": 404 ")) throw err; // deleted by hand: post it again
    }
  }
  const made = await api<{ id: string }>(env, "POST", `/channels/${board.channel_id}/messages`, body);
  await env.DB.prepare("INSERT OR REPLACE INTO stars (message_id, post_id) VALUES (?, ?)").bind(job.message_id, made.id).run();
}
