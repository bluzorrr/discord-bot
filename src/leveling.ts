import { levelFor, xpAt } from "./xp.ts";
import { type Env, type Interaction, api, defer, reply, has, ok, no, note, embeds, pager, avatarUrl, type Result, type User, optionMap, PERM, DANGEROUS, sometimes } from "./discord.ts";

export const gateway = (env: Env) => env.GATEWAY.get(env.GATEWAY.idFromName("main"));

export async function levelingCommand(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  const name = i.data!.name;
  const guild = i.guild_id!;
  const bot = gateway(env);

  if (name === "rank") {
    const target: string = optionMap(i.data!.options).user ?? i.member!.user.id;
    return defer(env, ctx, i, async () => {
      const [u, r] = await Promise.all([api<User>(env, "GET", `/users/${target}`), bot.rank(guild, target)]);
      const data = await bot.drawRank({ name: u.username, avatar: avatarUrl(u), level: r.level, into: r.into, need: r.need, place: r.place });
      return { kind: "bare", text: "", file: { name: "rank.png", data }, tip: sometimes(env) };
    });
  }
  if (name === "leaderboard") return defer(env, ctx, i, () => leaderboardPage(env, guild, 0));

  if (name === "xp") return xpCommand(env, ctx, i);

  const sub = i.data!.options![0];
  const listingRoles = name === "levelrole" && sub.name === "list"; // members may see what there is to earn
  if (!listingRoles && !has(env, i, PERM.MANAGE_GUILD)) return reply("You need the Manage Server permission.");
  const o = optionMap(sub.options);
  if (name === "levels" && sub.name === "boost") {
    const action = sub.options![0];
    const chosen = optionMap(action.options);
    if (action.name === "list") {
      const list = await bot.boosts(guild);
      return reply(list.length ? `**XP boosts**\n${list.map((b) => `${b.kind === "role" ? `<@&${b.target}>` : `<#${b.target}>`}: ${b.multiplier}x`).join("\n")}` : "No XP boosts yet.", "plain");
    }
    const kind = action.name as "role" | "channel";
    const target: string = chosen[kind];
    if (target === guild) return reply("Pick a role other than @everyone.");
    const times = Number(chosen.multiplier);
    if (!(await bot.setBoost(guild, kind, target, times))) return reply("There are too many boosts. Remove one first.");
    const label = kind === "role" ? `<@&${target}>` : `<#${target}>`;
    return reply(times > 1 ? `${label} now gives **${times}x** XP.` : `${label} no longer has an XP boost.`, "success");
  }
  switch (`${name} ${sub.name}`) {
    case "levels on":
    case "levels off":
      await bot.configure(guild, { enabled: sub.name === "on" });
      return reply(`Leveling is now ${sub.name}.`, "success");
    case "levels channel":
      await bot.configure(guild, { channel: o.channel ?? null });
      return reply(o.channel ? `Level-ups will be posted in <#${o.channel}>.` : "Level-ups will be posted where the member is chatting.", "success");
    case "levelrole list": {
      const list = await bot.rewards(guild);
      return reply(list.length ? list.map((r) => `Level ${r.level}: <@&${r.role_id}>`).join("\n") : "No level roles yet.", "plain");
    }
    case "levelrole remove":
      await bot.setReward(guild, o.level, null);
      return reply(`Removed the role for level ${o.level}.`, "success");
    default: // levelrole add
      return defer(env, ctx, i, async () => {
        const roles = await api<{ id: string; permissions: string; managed: boolean }[]>(env, "GET", `/guilds/${guild}/roles`);
        const role = roles.find((r) => r.id === o.role);
        if (!role || role.id === guild || role.managed || (BigInt(role.permissions) & DANGEROUS) !== 0n) {
          return no("Pick a normal role. Level roles can't have moderation or admin permissions.");
        }
        await bot.setReward(guild, o.level, o.role);
        return ok(`Members reaching level ${o.level} will get <@&${o.role}>. Keep my role above it.`);
      });
  }
}

const ADMINS_ONLY = "Only administrators can use this.";

/** Gives the level roles a member has now earned, and takes back the ones they no longer have. */
async function syncRoles(env: Env, guild: string, user: string, level: number): Promise<string> {
  const rewards = await gateway(env).rewards(guild);
  if (!rewards.length) return "";
  try {
    const { roles } = await api<{ roles: string[] }>(env, "GET", `/guilds/${guild}/members/${user}`);
    for (const r of rewards) {
      const due = level >= r.level;
      if (due !== roles.includes(r.role_id)) await api(env, due ? "PUT" : "DELETE", `/guilds/${guild}/members/${user}/roles/${r.role_id}`);
    }
    return "";
  } catch (err) {
    console.error(err);
    return "\nI couldn't update their level roles.";
  }
}

async function xpCommand(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  if (!has(env, i, 0n)) return reply(ADMINS_ONLY); // has() always lets administrators through
  const guild = i.guild_id!;
  const first = i.data!.options![0];
  if (first.name === "reset") {
    // It can't be undone, so ask first. Only the person who asked can confirm.
    const by = i.member!.user.id;
    return Response.json({ type: 4, data: {
      embeds: embeds(note("This wipes **everyone's** XP in this server and can't be undone. Are you sure?")),
      components: [{ type: 1, components: [
        { type: 2, style: 4, label: "Reset all XP", custom_id: `xp:reset:${by}` },
        { type: 2, style: 2, label: "Cancel", custom_id: `xp:cancel:${by}` },
      ] }],
    } });
  }
  const sub = first.name === "set" ? first.options![0] : first;
  const o = optionMap(sub.options);
  return defer(env, ctx, i, async () => {
    const bot = gateway(env);
    let total: number;
    if (first.name === "set") {
      total = xpAt(o.level);
      await bot.setXp(guild, o.user, total);
    } else {
      total = await bot.changeXp(guild, o.user, first.name === "add" ? o.amount : -o.amount);
    }
    const { level } = levelFor(total);
    return ok(`<@${o.user}> is now level **${level}** with ${total} XP.${await syncRoles(env, guild, o.user, level)}`);
  });
}

/** The confirm and cancel buttons of /xp reset server. */
export async function xpButton(env: Env, i: Interaction): Promise<Response> {
  const [, action, by] = i.data!.custom_id!.split(":");
  if (i.member!.user.id !== by || !has(env, i, 0n)) {
    return Response.json({ type: 4, data: { embeds: embeds(no("Only the admin who asked can use these.")), flags: 64 } });
  }
  if (action === "reset") await gateway(env).resetXp(i.guild_id!);
  const result = action === "reset" ? ok("Everyone's XP has been reset.") : note("Nothing was reset.");
  return Response.json({ type: 7, data: { embeds: embeds(result), components: [] } });
}

export async function leaderboardPage(env: Env, guild: string, page: number): Promise<Result> {
  const bot = gateway(env);
  const at = Math.max(page, 0);
  const { rows, total } = await bot.leaderboard(guild, at * 5);
  if (!rows.length) return { kind: "plain", text: "Nobody has XP yet." };
  const entries = await Promise.all(rows.map(async (row, n) => {
    // Someone whose account can't be read still keeps their place.
    const u = await api<User>(env, "GET", `/users/${row.user_id}`).catch(() => ({ id: row.user_id, username: "unknown", avatar: null }));
    const { level, into, need } = levelFor(row.xp);
    return { place: at * 5 + n + 1, name: u.username, avatar: avatarUrl(u), level, progress: into / need };
  }));
  const server = await api<{ name: string }>(env, "GET", `/guilds/${guild}`);
  const pages = Math.ceil(total / 5);
  return {
    kind: "plain",
    title: server.name,
    text: "",
    footer: `Overall XP • Page ${at + 1}/${pages}`,
    file: { name: "leaderboard.png", data: await bot.drawLeaderboard(entries) },
    components: pager(at, pages, (p) => `lb:${p}`),
    tip: sometimes(env),
  };
}

export function leaderboardButton(env: Env, ctx: ExecutionContext, i: Interaction): Response | Promise<Response> {
  const page = Number(i.data!.custom_id!.split(":")[1]);
  return defer(env, ctx, i, () => leaderboardPage(env, i.guild_id!, page), { button: true });
}
