/** /blacklist: shuts members, roles and channels out of giveaways, XP and applications. */
import { type Env, type Interaction, reply, has, optionMap, PERM } from "./discord.ts";
import { gateway } from "./leveling.ts";
import { AREAS, MAX_BLOCKS, mention, type Area, type BlockKind } from "./blocks.ts";

const EFFECT: Record<Area, [string, string]> = {
  giveaways: ["can't enter or win giveaways", "giveaways can't be posted there and messages there don't count"],
  leveling: ["earns no XP", "messages there earn no XP"],
  applications: ["can't apply", "nobody can apply from there"],
};

export async function blacklistCommand(env: Env, i: Interaction): Promise<Response> {
  if (!has(env, i, PERM.MANAGE_GUILD)) return reply("You need the Manage Server permission.");
  const guild = i.guild_id!;
  const bot = gateway(env);
  const sub = i.data!.options![0];
  const o = optionMap(sub.options);

  if (sub.name === "list") {
    const sections = await Promise.all(AREAS.filter((a) => !o.area || a === o.area).map(async (area) => {
      const list = await bot.blockList(guild, area);
      return `**${area[0].toUpperCase()}${area.slice(1)}**\n${list.map(mention).join(" ") || "Nothing is blacklisted."}`;
    }));
    return reply(sections.join("\n\n").slice(0, 3900), "plain");
  }

  const area = o.area as Area;
  if (!AREAS.includes(area)) return reply("Choose giveaways, leveling or applications.");
  const targets = (["user", "role", "channel"] as BlockKind[]).filter((kind) => o[kind]).map((kind) => ({ kind, target: String(o[kind]) }));
  if (!targets.length) return reply("Choose a user, a role or a channel.");
  if (targets.some((t) => t.target === guild)) return reply("Pick a role other than @everyone.");
  const adding = sub.name === "add";
  const lines: string[] = [];
  for (const t of targets) {
    const changed = await bot.blockSet(guild, area, t.kind, t.target, adding);
    const what = EFFECT[area][t.kind === "channel" ? 1 : 0];
    if (!changed) lines.push(adding ? `${mention(t)} is already on the ${area} blacklist, or the list is full (${MAX_BLOCKS}).` : `${mention(t)} isn't on the ${area} blacklist.`);
    else lines.push(adding ? `${mention(t)} is blacklisted: ${what}.` : `${mention(t)} is off the ${area} blacklist.`);
  }
  return reply(lines.join("\n"), "success");
}
