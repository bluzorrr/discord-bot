/** Sets up Discord's built-in AutoMod. Discord enforces these rules itself, even if the bot is offline. */
import { type Env, type Result, api, ok, no } from "./discord.ts";

const PREFIX = "Guard: ";
const BLOCKED = "Your message was blocked by this server's rules.";

const SWEAR = "(fuck|f\\*ck|fck|shit|bitch|b\\*tch|asshole|dickhead|cunt|bastard|moron|idiot|retard|loser|whore|slut)";
/** Swearing aimed at a person: "f you", "you're a ...", "stfu", or a mention next to an insult. */
export const INSULTS = [
  "(?i)\\b(fuck|f\\*ck|fck|screw)\\s*(you|u|ur|off|yourself|urself)\\b",
  `(?i)\\b(you|u|ur|you're|youre)\\b(\\s+\\w+){0,3}\\s+${SWEAR}`,
  `(?i)<@!?\\d+>.{0,30}\\b${SWEAR}`,
  `(?i)\\b${SWEAR}.{0,30}<@!?\\d+>`,
  "(?i)\\b(stfu|gtfo|kys)\\b",
];
const SCAMS = [
  "(?i)free\\s*(discord\\s*)?nitro",
  "(?i)(dlscord|discrod|d1scord|disc0rd|discordgift|steamcommunlty|steancommunity|steamcomunity)\\S*\\.\\S+",
  "(?i)(discord\\.gg|discord(app)?\\.com/invite)/\\S+",
];

interface Rule { id: string; name: string; creator_id: string; trigger_type: number }

export function rules(blockInsults: boolean, logChannel: string | null) {
  const block = { type: 1, metadata: { custom_message: BLOCKED } };
  const alert = logChannel ? [{ type: 2, metadata: { channel_id: logChannel } }] : [];
  const timeout = { type: 3, metadata: { duration_seconds: 600 } };
  const rule = (name: string, trigger_type: number, trigger_metadata: object, actions: object[]) =>
    ({ name: PREFIX + name, event_type: 1, trigger_type, trigger_metadata, actions, enabled: true });
  return [
    // Slurs and sexual content are always blocked. Plain profanity stays allowed.
    rule("slurs and sexual content", 4, { presets: [2, 3] }, [block, ...alert]),
    rule("spam", 3, {}, [block, ...alert]),
    rule("mention spam and raids", 5, { mention_total_limit: 5, mention_raid_protection_enabled: true }, [block, ...alert, timeout]),
    rule("scams and invites", 1, { regex_patterns: SCAMS }, [block, ...alert, timeout]),
    ...(blockInsults ? [rule("insults at others", 1, { regex_patterns: INSULTS }, [block, ...alert])] : []),
  ];
}

export async function automod(env: Env, guild: string, on: boolean, blockInsults: boolean): Promise<Result> {
  const path = `/guilds/${guild}/auto-moderation/rules`;
  const existing = await api<Rule[]>(env, "GET", path);
  // Only rules this bot made are ever changed or deleted.
  const mine = existing.filter((r) => r.creator_id === env.DISCORD_APPLICATION_ID && r.name.startsWith(PREFIX));

  if (!on) {
    for (const r of mine) await api(env, "DELETE", `${path}/${r.id}`);
    return ok(mine.length ? `AutoMod is off. I removed my ${mine.length} rules.` : "I had no AutoMod rules to remove.");
  }

  const row = await env.DB.prepare("SELECT log_channel_id FROM mod_config WHERE guild_id = ?").bind(guild).first<{ log_channel_id: string | null }>();
  const wanted = rules(blockInsults, row?.log_channel_id ?? null);
  const failed: string[] = [];
  let active = 0;
  for (const r of mine.filter((r) => !wanted.some((w) => w.name === r.name))) await api(env, "DELETE", `${path}/${r.id}`);
  for (const w of wanted) {
    const old = mine.find((r) => r.name === w.name);
    try {
      const { trigger_type, ...changes } = w;
      if (old) await api(env, "PATCH", `${path}/${old.id}`, changes);
      else await api(env, "POST", path, w);
      active++;
    } catch (err) {
      if (String(err).includes(": 403 ")) throw err;
      console.error(err);
      failed.push(w.name.slice(PREFIX.length));
    }
  }
  if (!active) return no("Discord refused every rule. Remove your own AutoMod rules of the same kinds and try again.");
  return ok(
    `AutoMod is on with ${active} rules. Swearing at others is **${blockInsults ? "blocked" : "allowed"}**.` +
    (failed.length ? `\nNot added: ${failed.join(", ")}. Discord limits how many of these a server can have, so check your existing rules.` : "") +
    (row?.log_channel_id ? "" : "\nRun /modlog and then this again to get alerts."),
  );
}
