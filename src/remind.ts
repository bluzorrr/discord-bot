/** /remind and b!remind: a DM with a ping when the time comes. */
import { type Env, type Interaction, api, reply, ok, note, embeds } from "./discord.ts";
import { gateway } from "./leveling.ts";

export interface Reminder { id: number; user_id: string; channel_id: string; name: string; due: number }
const MAX_PENDING = 20;
const LONGEST = 365 * 86400;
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
}

/** False when the member already has as many as they may. `due` is in seconds. */
export function addReminder(sql: SqlStorage, user: string, channel: string, name: string, due: number): boolean {
  if ((sql.exec("SELECT COUNT(*) AS n FROM reminders WHERE user_id = ?", user).toArray()[0].n as number) >= MAX_PENDING) return false;
  sql.exec("INSERT INTO reminders (user_id, channel_id, name, due) VALUES (?, ?, ?, ?)", user, channel, name, due);
  return true;
}

/** Sends the reminders that are due. Returns when to look again, in milliseconds, or null. */
export async function runReminders(env: Env, sql: SqlStorage): Promise<number | null> {
  const due = sql.exec("SELECT * FROM reminders WHERE due <= ? ORDER BY due LIMIT 4", Math.floor(Date.now() / 1000)).toArray() as unknown as Reminder[];
  for (const r of due) {
    sql.exec("DELETE FROM reminders WHERE id = ?", r.id);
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
  const next = sql.exec("SELECT MIN(due) AS due FROM reminders").toArray()[0].due as number | null;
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
