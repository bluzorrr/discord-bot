import { levelFor } from "./xp.ts";
import { type Env, type Interaction, api, defer, reply, has, ok, no, pager, avatarUrl, type Result, type User, optionMap, PERM, DANGEROUS } from "./discord.ts";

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
      return { kind: "bare", text: "", file: { name: "rank.png", data } };
    });
  }
  if (name === "leaderboard") return defer(env, ctx, i, () => leaderboardPage(env, guild, 0));

  if (!has(env, i, PERM.MANAGE_GUILD)) return reply("You need the Manage Server permission.");
  const sub = i.data!.options![0];
  const o = optionMap(sub.options);
  switch (`${name} ${sub.name}`) {
    case "levels on":
    case "levels off":
      await bot.configure(guild, { enabled: sub.name === "on" });
      return reply(`Leveling is now ${sub.name}.`, "success");
    case "levels channel":
      await bot.configure(guild, { channel: o.channel ?? null });
      return reply(o.channel ? `Level-ups will be posted in <#${o.channel}>.` : "Level-ups will be posted where the member is chatting.", "success");
    case "levels setxp":
      await bot.setXp(guild, o.user, o.amount);
      return reply(`<@${o.user}> now has ${o.amount} XP.`, "success");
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
  };
}

export function leaderboardButton(env: Env, ctx: ExecutionContext, i: Interaction): Response | Promise<Response> {
  const page = Number(i.data!.custom_id!.split(":")[1]);
  return defer(env, ctx, i, () => leaderboardPage(env, i.guild_id!, page), { button: true });
}
