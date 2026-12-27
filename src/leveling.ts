import { type Env, type Interaction, api, defer, reply, publicReply, has, ok, no, optionMap, PERM, DANGEROUS } from "./discord.ts";

export const gateway = (env: Env) => env.GATEWAY.get(env.GATEWAY.idFromName("main"));

export async function levelingCommand(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  const name = i.data!.name;
  const guild = i.guild_id!;
  const bot = gateway(env);

  if (name === "rank") {
    const user: string = optionMap(i.data!.options).user ?? i.member!.user.id;
    const r = await bot.rank(guild, user);
    return publicReply(r.xp ? `<@${user}> is level ${r.level}, rank #${r.place}. ${r.into}/${r.need} XP to the next level (${r.xp} total).` : `<@${user}> has no XP yet.`);
  }
  if (name === "leaderboard") {
    const top = await bot.leaderboard(guild);
    return publicReply(top.length ? top.map((r, n) => `${n + 1}. <@${r.user_id}>: ${r.xp} XP`).join("\n") : "Nobody has XP yet.");
  }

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
