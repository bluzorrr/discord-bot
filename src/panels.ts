import { type Env, type Interaction, api, reply, defer, isAdmin } from "./discord.ts";

export interface Panel {
  message_id: string;
  guild_id: string;
  channel_id: string;
  title: string;
  description: string;
  color: number;
  button_label: string;
  button_style: number;
  footer: string | null;
  image: string | null;
  thumbnail: string | null;
}

const COLORS: Record<string, number> = { blue: 0x5865f2, green: 0x57f287, yellow: 0xfee75c, red: 0xed4245, pink: 0xeb459e, white: 0xffffff, black: 0x010101, purple: 0x9b59b6, orange: 0xe67e22 };
export const DEFAULT_COLOR = COLORS.blue;
export const DEFAULT_WELCOME_TITLE = "Ticket opened";
export const DEFAULT_WELCOME = "Describe your problem and staff will reply.";

export function parseColor(input?: string): number | null {
  if (!input?.trim()) return DEFAULT_COLOR;
  const value = input.trim().toLowerCase();
  if (value in COLORS) return COLORS[value];
  const hex = value.replace(/^#/, "");
  return /^[0-9a-f]{6}$/.test(hex) ? parseInt(hex, 16) : null;
}

export const panelMessage = (p: Omit<Panel, "message_id" | "guild_id" | "channel_id">) => ({
  embeds: [{
    title: p.title,
    description: p.description,
    color: p.color,
    ...(p.footer && { footer: { text: p.footer } }),
    ...(p.image && { image: { url: p.image } }),
    ...(p.thumbnail && { thumbnail: { url: p.thumbnail } }),
  }],
  components: [{ type: 1, components: [{ type: 2, style: p.button_style, label: p.button_label, custom_id: "ticket:open" }] }],
});

export async function savePanel(env: Env, p: Panel): Promise<void> {
  await env.DB.prepare(
    "INSERT OR REPLACE INTO panels (message_id, guild_id, channel_id, title, description, color, button_label, button_style, footer, image, thumbnail) " +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(p.message_id, p.guild_id, p.channel_id, p.title, p.description, p.color, p.button_label, p.button_style, p.footer, p.image, p.thumbnail).run();
}

const findPanel = (env: Env, guildId: string, messageId: string) =>
  env.DB.prepare("SELECT * FROM panels WHERE message_id = ? AND guild_id = ?").bind(messageId, guildId).first<Panel>();

export async function panelsCommand(env: Env, i: Interaction): Promise<Response> {
  if (!isAdmin(i)) return reply("You need the Manage Server permission.");
  const { results } = await env.DB.prepare("SELECT * FROM panels WHERE guild_id = ? ORDER BY rowid DESC LIMIT 25").bind(i.guild_id).all<Panel>();
  const components: unknown[] = [];
  if (results.length) {
    components.push({ type: 1, components: [{
      type: 3,
      custom_id: "panels:pick",
      placeholder: "Choose a panel to edit",
      options: results.map((p, n) => ({ label: `${n + 1}. ${p.title}`.slice(0, 100), value: p.message_id })),
    }] });
  }
  components.push({ type: 1, components: [{ type: 2, style: 2, label: "Edit welcome message", custom_id: "panels:welcome" }] });
  const list = results.map((p, n) => `${n + 1}. <#${p.channel_id}> https://discord.com/channels/${p.guild_id}/${p.channel_id}/${p.message_id}`);
  return Response.json({ type: 4, data: {
    content: list.length ? list.join("\n").slice(0, 2000) : "No saved panels yet. Post one with /panel.",
    components,
    flags: 64 | 4, // only you can see it, and no link previews
    allowed_mentions: { parse: [] },
  } });
}

const field = (id: string, label: string, value: string, max: number, paragraph = false, required = true) => ({
  type: 18,
  label,
  component: { type: 4, custom_id: id, style: paragraph ? 2 : 1, max_length: max, required, ...(value && { value }) },
});
const modal = (custom_id: string, title: string, components: unknown[]) => Response.json({ type: 9, data: { custom_id, title, components } });

export async function pickPanel(env: Env, i: Interaction): Promise<Response> {
  if (!isAdmin(i)) return reply("You need the Manage Server permission.");
  const p = await findPanel(env, i.guild_id!, i.data!.values![0]);
  if (!p) return reply("That panel no longer exists.");
  return modal(`panel:edit:${p.message_id}`, "Edit panel", [
    field("title", "Title", p.title, 256),
    field("description", "Description", p.description, 4000, true),
    field("color", "Color (#ff8800 or a name)", "#" + p.color.toString(16).padStart(6, "0"), 20, false, false),
    field("button_label", "Button text", p.button_label, 80),
    field("footer", "Footer", p.footer ?? "", 2048, false, false),
  ]);
}

export async function welcomeForm(env: Env, i: Interaction): Promise<Response> {
  if (!isAdmin(i)) return reply("You need the Manage Server permission.");
  const cfg = await env.DB.prepare("SELECT welcome_title, welcome_message FROM guild_config WHERE guild_id = ?")
    .bind(i.guild_id).first<{ welcome_title: string | null; welcome_message: string | null }>();
  if (!cfg) return reply("Run /setup tickets first.");
  return modal("welcome:edit", "Edit welcome message", [
    field("title", "Title", cfg.welcome_title ?? DEFAULT_WELCOME_TITLE, 256),
    field("description", "Description", cfg.welcome_message ?? DEFAULT_WELCOME, 4000, true),
  ]);
}

const formValues = (i: Interaction): Record<string, string> =>
  Object.fromEntries((i.data!.components ?? []).map((c) => [c.component!.custom_id, c.component!.value.trim()]));

export async function submitForm(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  if (!isAdmin(i)) return reply("You need the Manage Server permission.");
  const id = i.data!.custom_id!;
  const form = formValues(i);
  if (!form.title || !form.description) return reply("The title and description can't be empty.");

  if (id === "welcome:edit") {
    const res = await env.DB.prepare("UPDATE guild_config SET welcome_title = ?, welcome_message = ? WHERE guild_id = ?")
      .bind(form.title, form.description, i.guild_id).run();
    return reply(res.meta.changes ? "Welcome message saved. New tickets will use it." : "Run /setup tickets first.");
  }

  const old = await findPanel(env, i.guild_id!, id.slice("panel:edit:".length));
  if (!old) return reply("That panel no longer exists.");
  const color = parseColor(form.color);
  if (color === null) return reply("Use a color like #ff8800, or a name such as red, green or purple.");
  const next: Panel = { ...old, title: form.title, description: form.description, color, button_label: form.button_label || old.button_label, footer: form.footer || null };

  return defer(env, ctx, i, async () => {
    try {
      await api(env, "PATCH", `/channels/${old.channel_id}/messages/${old.message_id}`, panelMessage(next));
    } catch (err) {
      if (!String(err).includes(": 404 ")) throw err;
      await env.DB.prepare("DELETE FROM panels WHERE message_id = ?").bind(old.message_id).run();
      return "That panel was deleted in Discord, so I removed it from the list.";
    }
    await savePanel(env, next);
    return "Panel updated.";
  });
}
