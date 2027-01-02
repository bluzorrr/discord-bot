/** /note, /notes, b!note, b!notes: private staff notes about a member. They are not warnings. */
import { type Env, type Interaction, api, embeds, has, ok, no, optionMap, textBlock, V2, PERM } from "./discord.ts";

export const NOTE_COMMANDS = ["note", "notes"];
const PER_PAGE = 5;
const LENGTH = 500;
const MOST = 100; // per member

interface Note { id: number; author_id: string; text: string; at: number }

const hidden = (result: ReturnType<typeof ok>) => Response.json({ type: 4, data: { flags: 64, embeds: embeds(result), allowed_mentions: { parse: [] } } });
const denied = () => hidden(no("You don't have permission to use that."));

async function view(env: Env, guild: string, user: string, page: number): Promise<object[]> {
  const total = (await env.DB.prepare("SELECT COUNT(*) AS n FROM notes WHERE guild_id = ? AND user_id = ?").bind(guild, user).first<{ n: number }>())!.n;
  const pages = Math.max(1, Math.ceil(total / PER_PAGE));
  const at = Math.min(Math.max(0, page), pages - 1);
  const { results } = await env.DB.prepare("SELECT id, author_id, text, at FROM notes WHERE guild_id = ? AND user_id = ? ORDER BY id DESC LIMIT ? OFFSET ?")
    .bind(guild, user, PER_PAGE, at * PER_PAGE).all<Note>();
  const inside: object[] = [textBlock(`### Staff notes\n<@${user}> · ${total} note${total === 1 ? "" : "s"}${total ? ` · page ${at + 1} of ${pages}` : ""}`)];
  for (const n of results) {
    inside.push({ type: 14, divider: true, spacing: 1 }, {
      type: 9, components: [textBlock(`${n.text}\n-# By <@${n.author_id}> · <t:${n.at}:f>`)],
      accessory: { type: 2, style: 4, label: "Remove", custom_id: `notes:del:${user}:${n.id}:${at}` },
    });
  }
  const turn = (label: string, to: number) => ({ type: 2, style: 2, label, custom_id: `notes:page:${user}:${to}`, disabled: to < 0 || to >= pages });
  return [
    { type: 17, accent_color: 0x5865f2, components: inside },
    ...(pages > 1 ? [{ type: 1, components: [turn("Previous", at - 1), turn("Next", at + 1)] }] : []),
  ];
}

const list = async (env: Env, guild: string, user: string, page: number, type: 4 | 7) =>
  Response.json({ type, data: { flags: type === 4 ? V2 | 64 : V2, components: await view(env, guild, user, page), allowed_mentions: { parse: [] } } });

export async function noteCommand(env: Env, i: Interaction): Promise<Response> {
  if (!has(env, i, PERM.MODERATE)) return denied();
  const o = optionMap(i.data!.options);
  const guild = i.guild_id!, user = String(o.user);
  if (i.data!.name === "notes") return list(env, guild, user, 0, 4);
  const text = String(o.text ?? "").trim().slice(0, LENGTH);
  if (!text) return hidden(no("Write the note."));
  const total = (await env.DB.prepare("SELECT COUNT(*) AS n FROM notes WHERE guild_id = ? AND user_id = ?").bind(guild, user).first<{ n: number }>())!.n;
  if (total >= MOST) return hidden(no(`There are already ${MOST} notes on them. Remove some first.`));
  await env.DB.prepare("INSERT INTO notes (guild_id, user_id, author_id, text, at) VALUES (?, ?, ?, ?, ?)")
    .bind(guild, user, i.member!.user.id, text, Math.floor(Date.now() / 1000)).run();
  return hidden(ok(`Note saved on <@${user}>.`));
}

/** b!notes can't answer privately, so it posts a button that does. */
export const showNotes = (env: Env, channel: string, messageId: string, user: string) =>
  api(env, "POST", `/channels/${channel}/messages`, {
    content: "",
    components: [{ type: 1, components: [{ type: 2, style: 1, custom_id: `notes:open:${user}`, label: "Show notes" }] }],
    message_reference: { message_id: messageId, fail_if_not_exists: false },
    allowed_mentions: { parse: [] },
  });

export async function noteButton(env: Env, i: Interaction): Promise<Response> {
  // Checked on every press: someone may have lost the role since the list was opened.
  if (!has(env, i, PERM.MODERATE)) return denied();
  const [, action, user, first, second] = i.data!.custom_id!.split(":");
  const guild = i.guild_id!;
  if (action === "open") return list(env, guild, user, 0, 4);
  if (action === "del") {
    await env.DB.prepare("DELETE FROM notes WHERE id = ? AND guild_id = ? AND user_id = ?").bind(Number(first), guild, user).run();
    return list(env, guild, user, Number(second), 7);
  }
  return list(env, guild, user, Number(first), 7);
}

