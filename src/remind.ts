/** /remind and b!remind: a DM with a ping when the time comes. /reminders lists and removes them. */
import { type Env, type Interaction, api, reply, ok, note, embeds, textBlock, V2 } from "./discord.ts";
import { gateway } from "./leveling.ts";

export interface Reminder { id: number; user_id: string; channel_id: string; name: string; due: number }
const MAX_PENDING = 20;
const LONGEST = 365 * 86400;
const KEPT = 86400; // how long a finished one stays on the list
const PER_PAGE = 8; // Discord limits how much one message can hold
const UNITS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 };

/** "10m", "in 2 hours and 30 minutes" and the like, as seconds. Null if it can't be read or is out of range. */
export function parseWait(text: string): number | null {
  const clean = text.toLowerCase().replace(/^\s*in\b/, "").replace(/\band\b|,/g, "")
    .replace(/\s*(seconds?|secs?)\b/g, "s").replace(/\s*(minutes?|mins?)\b/g, "m").replace(/\s*(hours?|hrs?)\b/g, "h")
    .replace(/\s*days?\b/g, "d").replace(/\s*weeks?\b/g, "w").replace(/\s+/g, "");
  if (!/^(\d+[smhdw])+$/.test(clean)) return null;
  const total = [...clean.matchAll(/(\d+)([smhdw])/g)].reduce((sum, [, n, u]) => sum + Number(n) * UNITS[u], 0);
  return total >= 60 && total <= LONGEST ? total : null;
}

export function createReminderTables(sql: SqlStorage): void {
  sql.exec("CREATE TABLE IF NOT EXISTS reminders (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, channel_id TEXT NOT NULL, name TEXT NOT NULL, due INTEGER NOT NULL)");
  sql.exec("CREATE INDEX IF NOT EXISTS reminders_due ON reminders (due)");
  // Added after the table was first made. Fails harmlessly once it is there.
  try { sql.exec("ALTER TABLE reminders ADD COLUMN sent INTEGER NOT NULL DEFAULT 0"); } catch { /* already added */ }
}

/** False when the member already has as many as they may. `due` is in seconds. */
export function addReminder(sql: SqlStorage, user: string, channel: string, name: string, due: number): boolean {
  if ((sql.exec("SELECT COUNT(*) AS n FROM reminders WHERE user_id = ? AND sent = 0", user).toArray()[0].n as number) >= MAX_PENDING) return false;
  sql.exec("INSERT INTO reminders (user_id, channel_id, name, due) VALUES (?, ?, ?, ?)", user, channel, name, due);
  return true;
}

export function listReminders(sql: SqlStorage, user: string): { active: Reminder[]; ended: Reminder[] } {
  const rows = (where: string, ...args: (string | number)[]) => sql.exec(`SELECT * FROM reminders WHERE user_id = ? AND ${where}`, user, ...args).toArray() as unknown as Reminder[];
  return {
    active: rows("sent = 0 ORDER BY due"),
    ended: rows("sent = 1 AND due > ? ORDER BY due DESC LIMIT 10", Math.floor(Date.now() / 1000) - KEPT),
  };
}

export function removeReminder(sql: SqlStorage, user: string, id: number): void {
  sql.exec("DELETE FROM reminders WHERE id = ? AND user_id = ? AND sent = 0", id, user);
}

/** Sends the reminders that are due. Returns when to look again, in milliseconds, or null. */
export async function runReminders(env: Env, sql: SqlStorage): Promise<number | null> {
  const due = sql.exec("SELECT * FROM reminders WHERE sent = 0 AND due <= ? ORDER BY due LIMIT 4", Math.floor(Date.now() / 1000)).toArray() as unknown as Reminder[];
  sql.exec("DELETE FROM reminders WHERE sent = 1 AND due <= ?", Math.floor(Date.now() / 1000) - KEPT);
  for (const r of due) {
    sql.exec("UPDATE reminders SET sent = 1 WHERE id = ?", r.id);
    const ping = { content: `<@${r.user_id}>`, allowed_mentions: { users: [r.user_id] } };
    try {
      const dm = await api<{ id: string }>(env, "POST", "/users/@me/channels", { recipient_id: r.user_id });
      await api(env, "POST", `/channels/${dm.id}/messages`, { ...ping, embeds: embeds(note(`Your reminder \`${r.name}\` is activated. You set me to remind it for you at <t:${r.due}:f>.`)) });
    } catch (err) {
      console.error(err);
      // DMs are closed: say so where it was set, without showing the reminder's name to others.
      await api(env, "POST", `/channels/${r.channel_id}/messages`, { ...ping, embeds: embeds(note("Your reminder is due, but I couldn't DM you. Allow DMs from server members to get them.")) }).catch((e) => console.error(e));
    }
  }
  const next = sql.exec("SELECT MIN(due) AS due FROM reminders WHERE sent = 0").toArray()[0].due as number | null;
  return next === null ? null : Math.max(next * 1000, Date.now() + 2000);
}

export function remindForm(): Response {
  return Response.json({ type: 9, data: { custom_id: "remind:save", title: "Set a reminder", components: [
    { type: 18, label: "What time should I remind you?", description: "How long from now", component: { type: 4, style: 1, custom_id: "when", max_length: 60, placeholder: "10m, 2h 30m, 3d, 1 week" } },
    { type: 18, label: "What's the name for this reminder?", component: { type: 4, style: 1, custom_id: "name", max_length: 100, placeholder: "Study for the test" } },
  ] } });
}

export async function remindSubmit(env: Env, i: Interaction): Promise<Response> {
  const sent = Object.fromEntries((i.data!.components ?? []).map((c: any) => [c.component.custom_id, String(c.component.value ?? "")]));
  const wait = parseWait(sent.when ?? "");
  if (!wait) return hidden(reply("Write the time like `10m`, `2h 30m`, `3d` or `1 week` (1 minute to 1 year)."));
  const name = (sent.name ?? "").replace(/`/g, "'").replace(/\s+/g, " ").trim();
  if (!name) return hidden(reply("Give the reminder a name."));
  const due = Math.floor(Date.now() / 1000) + wait;
  if (!(await gateway(env).remind(i.member!.user.id, i.channel_id!, name, due))) return hidden(reply("You already have 20 reminders waiting. Wait for one to finish first."));
  return Response.json({ type: 4, data: { flags: 64, embeds: embeds(ok(`I'll DM you about \`${name}\` at <t:${due}:f> (<t:${due}:R>).`)) } });
}

const hidden = async (response: Response) => {
  const { type, data } = (await response.json()) as { type: number; data: { flags: number } };
  return Response.json({ type, data: { ...data, flags: data.flags | 64 } });
};

/** b!remind can't open a box by itself, so it gets a button that does. */
export const remindButton = (messageId: string) => ({
  content: "",
  components: [{ type: 1, components: [{ type: 2, style: 1, custom_id: "remind:open", label: "Set a reminder" }] }],
  message_reference: { message_id: messageId, fail_if_not_exists: false },
  allowed_mentions: { parse: [] },
});

const line = (r: Reminder) => `**\`${r.name}\`**\n<t:${r.due}:f> (<t:${r.due}:R>)`;

function listPage({ active, ended }: { active: Reminder[]; ended: Reminder[] }, page: number): object[] {
  const pages = Math.max(1, Math.ceil(active.length / PER_PAGE));
  const at = Math.min(Math.max(0, page), pages - 1);
  const inside: object[] = [textBlock(`### Your reminders\n**Active (${active.length})**${active.length ? "" : "\nNothing waiting. Set one with `/remind`."}`)];
  for (const r of active.slice(at * PER_PAGE, (at + 1) * PER_PAGE)) {
    inside.push({ type: 9, components: [textBlock(line(r))], accessory: { type: 2, style: 4, label: "Remove", custom_id: `rem:del:${r.id}:${at}` } });
  }
  inside.push({ type: 14, divider: true, spacing: 1 }, textBlock(`**Ended in the last 24 hours**\n${ended.length ? ended.map(line).join("\n") : "None."}`));
  const turn = (label: string, to: number) => ({ type: 2, style: 2, label, custom_id: `rem:page:${to}`, disabled: to < 0 || to >= pages });
  return [
    { type: 17, accent_color: 0x5865f2, components: inside },
    ...(pages > 1 ? [{ type: 1, components: [turn("Previous", at - 1), turn("Next", at + 1)] }] : []),
  ];
}

export async function remindersCommand(env: Env, i: Interaction): Promise<Response> {
  const list = await gateway(env).reminders(i.member!.user.id);
  return Response.json({ type: 4, data: { flags: V2 | 64, components: listPage(list, 0), allowed_mentions: { parse: [] } } });
}

/** The Remove, Previous and Next buttons under /reminders. */
export async function remindersButton(env: Env, i: Interaction): Promise<Response> {
  const [, action, first, second] = i.data!.custom_id!.split(":");
  const user = i.member!.user.id;
  if (action === "del") await gateway(env).unremind(user, Number(first));
  const list = await gateway(env).reminders(user);
  return Response.json({ type: 7, data: { flags: V2, components: listPage(list, Number(action === "del" ? second : first)), allowed_mentions: { parse: [] } } });
}
