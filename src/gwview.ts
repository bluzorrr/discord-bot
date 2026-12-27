/** How giveaway messages look. */
import { type Result, V2, layout, textBlock } from "./discord.ts";

export interface Bonus { id: string; name: string; entries: number }
export interface Giveaway {
  id: string; guild_id: string; channel_id: string; message_id: string | null; creator_id: string; host_id: string;
  prize: string; winners: number; duration: number; ends_at: number; created: number; state: "draft" | "active" | "ended";
  dm_winner: boolean; dm_host: boolean; daily: number; server_tag: boolean; roles: Bonus[];
  required_role: string | null; bypass_role: string | null; winner_role: string | null; thumbnail: string | null;
  /** Seconds winners have to claim; 0 means no claiming. */
  claim: number;
  custom: { title?: string; text?: string; color?: number; content?: string };
  /** Where the preview message is, once known. */
  preview?: string;
}

export const button = (style: number, label: string, custom_id: string, emoji?: string, disabled = false) =>
  ({ type: 2, style, ...(label && { label }), custom_id, disabled, ...(emoji && { emoji: { name: emoji } }) });
export const row = (...components: object[]) => ({ type: 1, components });

export function duration(seconds: number): string {
  const parts: string[] = [];
  let left = seconds;
  for (const [name, size] of [["day", 86400], ["hour", 3600], ["minute", 60], ["second", 1]] as const) {
    const n = Math.floor(left / size);
    left %= size;
    if (n) parts.push(`${n} ${name}${n === 1 ? "" : "s"}`);
  }
  return parts.join(" ") || "0 seconds";
}

export function card(g: Giveaway, count: number, winners: string[] = []): Result {
  const draft = g.state === "draft";
  const ended = g.state === "ended";
  const ends = draft ? Math.floor(Date.now() / 1000) + g.duration : g.ends_at;
  const must = [
    ...(g.required_role ? [`• the <@&${g.required_role}> role`] : []),
    ...(g.server_tag ? ["• this server's tag"] : []),
    ...(g.daily ? [`• sent ${g.daily} messages today`] : []),
  ];
  const lines = [
    ended ? "This giveaway has ended." : g.custom.text ?? "Click 🎉 button to enter!",
    ended ? `Winners: ${winners.map((w) => `<@${w}>`).join(", ") || "**nobody**"}` : `Winners: **${g.winners}**`,
    `Hosted by: <@${g.host_id}>`,
    draft ? `Duration: **${duration(g.duration)}**` : `${ended ? "Ended" : "Ends"}: <t:${ends}:R> (<t:${ends}:f>)`,
    ...(ended ? [`Participants: **${count}**`] : []),
    ...(g.winner_role ? [`Winner Role: <@&${g.winner_role}>`] : []),
    ...(g.claim ? [`Claim Time: **${duration(g.claim)}**`] : []),
  ];
  const blocks = [
    ...(g.roles.length ? [["**Extra Entries:**", ...g.roles.map((r) => `<@&${r.id}>: **${r.entries}** entries`)].join("\n")] : []),
    ...(must.length ? [["Must have:", ...must, ...(g.bypass_role ? [`Requirements Bypass Role: <@&${g.bypass_role}>`] : [])].join("\n")] : []),
  ];
  return {
    kind: "plain",
    title: (g.custom.title ?? g.prize).slice(0, 256),
    text: lines.join("\n"),
    blocks,
    color: g.custom.color ?? 0x3498db,
    thumb: g.thumbnail ?? undefined,
    footer: `ID ${g.id} • ${ended ? "Ended" : "Ends"} at`,
    timestamp: new Date(ends * 1000).toISOString(),
  };
}

/** The public message for a running or finished giveaway. */
export function view(g: Giveaway, count: number, winners: string[] = []) {
  return {
    flags: V2,
    components: [
      ...(g.custom.content ? [textBlock(g.custom.content)] : []),
      ...layout(card(g, count, winners)),
      row(
        button(1, String(count), `gw:enter:${g.id}`, "🎉", g.state !== "active"),
        button(2, "Participants", `gw:people:${g.id}:0`, "👥"),
      ),
    ],
    allowed_mentions: { parse: [] },
  };
}

/** What the host sees before anything is posted. */
export function preview(g: Giveaway, expires: number) {
  const emoji = "<a:clurkyExclamation:1518328359959007273>";
  const settings = `Posts in <#${g.channel_id}> • DM winners: **${g.dm_winner ? "on" : "off"}** • DM host: **${g.dm_host ? "on" : "off"}**${g.custom.content ? `\nMessage above it: ${g.custom.content}` : ""}`;
  return {
    flags: V2,
    components: [
      textBlock(`${emoji} Review your giveaway and **click "Start" to start this giveaway**! This message expires <t:${expires}:R>! ${emoji}`),
      ...layout(card(g, 0)),
      textBlock(`-# ${settings}`),
      row(button(1, "Edit", `gw:edit:${g.id}`, "🔧"), button(3, "Start", `gw:start:${g.id}`, "▶️")),
      row(button(1, "Customize Message", `gw:custom:${g.id}`, "✨"), button(1, "Claim Time", `gw:claimtime:${g.id}`, "⏱️")),
      row(button(4, "Cancel", `gw:cancel:${g.id}`, "✖️")),
    ],
    allowed_mentions: { parse: [] },
  };
}

export const claimButton = (id: string) => [row(button(3, "Claim prize", `gw:claim:${id}`, "🎁"))];
