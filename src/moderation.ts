import { type Env, type Interaction, api, defer, reply, has, optionMap, PERM } from "./discord.ts";

interface Role { id: string; position: number }

const PERMISSIONS: Record<string, bigint> = {
  ban: PERM.BAN, unban: PERM.BAN, kick: PERM.KICK,
  timeout: PERM.MODERATE, untimeout: PERM.MODERATE, warn: PERM.MODERATE, warnings: PERM.MODERATE, clearwarnings: PERM.MODERATE,
  purge: PERM.MANAGE_MESSAGES, slowmode: PERM.MANAGE_CHANNELS, lock: PERM.MANAGE_CHANNELS, unlock: PERM.MANAGE_CHANNELS,
  modlog: PERM.MANAGE_GUILD,
};
export const isModCommand = (name: string) => name in PERMISSIONS;

/** Returns why the caller may not act on the target, or null if they may. */
async function blocked(env: Env, i: Interaction, target: string): Promise<string | null> {
  if (target === i.member!.user.id) return "You can't do that to yourself.";
  if (target === env.DISCORD_APPLICATION_ID) return "I can't do that to myself.";
  const guild = await api<{ owner_id: string; roles: Role[] }>(env, "GET", `/guilds/${i.guild_id}`);
  if (target === guild.owner_id) return "You can't do that to the server owner.";
  if (i.member!.user.id === guild.owner_id) return null;
  let roles: string[];
  try {
    roles = (await api<{ roles: string[] }>(env, "GET", `/guilds/${i.guild_id}/members/${target}`)).roles;
  } catch (err) {
    if (String(err).includes(": 404 ")) return null; // not in the server, so no roles to outrank
    throw err;
  }
  const top = (ids: string[]) => Math.max(0, ...guild.roles.filter((r) => ids.includes(r.id)).map((r) => r.position));
  return top(i.member!.roles) > top(roles) ? null : "Their highest role is equal to or above yours.";
}

async function log(env: Env, i: Interaction, text: string): Promise<void> {
  const row = await env.DB.prepare("SELECT log_channel_id FROM mod_config WHERE guild_id = ?").bind(i.guild_id).first<{ log_channel_id: string }>();
  if (!row) return;
  // A broken log channel must not make a finished action look failed.
  await api(env, "POST", `/channels/${row.log_channel_id}/messages`, {
    content: `${text}\nBy <@${i.member!.user.id}>`, allowed_mentions: { parse: [] },
  }).catch((err) => console.error(err));
}

export function moderationCommand(env: Env, ctx: ExecutionContext, i: Interaction): Response {
  const name = i.data!.name;
  if (!has(i, PERMISSIONS[name])) return reply("You don't have permission to use that.");
  const o = optionMap(i.data!.options);
  const guild = i.guild_id!;
  const channel = i.channel_id!;
  const user: string = o.user;
  const reason: string = o.reason ?? "No reason given";

  return defer(env, ctx, i, async () => {
    const finish = async (result: string) => {
      await log(env, i, result);
      return result;
    };
    if (["ban", "kick", "timeout", "untimeout", "warn", "clearwarnings"].includes(name)) {
      const why = await blocked(env, i, user);
      if (why) return why;
    }

    switch (name) {
      case "ban":
        await api(env, "PUT", `/guilds/${guild}/bans/${user}`, { delete_message_seconds: (o.delete_days ?? 0) * 86400 }, reason);
        return finish(`Banned <@${user}>: ${reason}`);
      case "unban":
        await api(env, "DELETE", `/guilds/${guild}/bans/${o.user_id}`, undefined, reason);
        return finish(`Unbanned <@${o.user_id}>.`);
      case "kick":
        await api(env, "DELETE", `/guilds/${guild}/members/${user}`, undefined, reason);
        return finish(`Kicked <@${user}>: ${reason}`);
      case "timeout":
        await api(env, "PATCH", `/guilds/${guild}/members/${user}`, { communication_disabled_until: new Date(Date.now() + o.minutes * 60_000).toISOString() }, reason);
        return finish(`Timed out <@${user}> for ${o.minutes} minutes: ${reason}`);
      case "untimeout":
        await api(env, "PATCH", `/guilds/${guild}/members/${user}`, { communication_disabled_until: null }, reason);
        return finish(`Removed the timeout from <@${user}>.`);
      case "warn": {
        await env.DB.prepare("INSERT INTO warnings (guild_id, user_id, mod_id, reason, created_at) VALUES (?, ?, ?, ?, ?)")
          .bind(guild, user, i.member!.user.id, reason, Math.floor(Date.now() / 1000)).run();
        const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM warnings WHERE guild_id = ? AND user_id = ?").bind(guild, user).first<{ n: number }>();
        return finish(`Warned <@${user}> (warning ${row!.n}): ${reason}`);
      }
      case "warnings": {
        const { results } = await env.DB.prepare("SELECT reason, mod_id, created_at FROM warnings WHERE guild_id = ? AND user_id = ? ORDER BY id DESC LIMIT 10")
          .bind(guild, user).all<{ reason: string; mod_id: string; created_at: number }>();
        if (!results.length) return `<@${user}> has no warnings.`;
        return results.map((w) => `<t:${w.created_at}:d> by <@${w.mod_id}>: ${w.reason.slice(0, 150)}`).join("\n");
      }
      case "clearwarnings":
        await env.DB.prepare("DELETE FROM warnings WHERE guild_id = ? AND user_id = ?").bind(guild, user).run();
        return finish(`Cleared the warnings of <@${user}>.`);
      case "purge": {
        const messages = await api<{ id: string }[]>(env, "GET", `/channels/${channel}/messages?limit=${o.amount}`);
        // Discord only bulk-deletes messages younger than 14 days; the ID holds the creation time.
        const cutoff = Date.now() - 14 * 86400_000 + 60_000;
        const ids = messages.map((m) => m.id).filter((id) => Number(BigInt(id) >> 22n) + 1420070400000 > cutoff);
        if (ids.length === 1) await api(env, "DELETE", `/channels/${channel}/messages/${ids[0]}`, undefined, reason);
        else if (ids.length) await api(env, "POST", `/channels/${channel}/messages/bulk-delete`, { messages: ids }, reason);
        return finish(`Deleted ${ids.length} messages in <#${channel}>.`);
      }
      case "slowmode":
        await api(env, "PATCH", `/channels/${channel}`, { rate_limit_per_user: o.seconds }, reason);
        return finish(o.seconds ? `Slowmode in <#${channel}> is now ${o.seconds}s.` : `Slowmode is off in <#${channel}>.`);
      case "lock":
      case "unlock": {
        const info = await api<{ permission_overwrites?: { id: string; allow: string; deny: string }[] }>(env, "GET", `/channels/${channel}`);
        const old = info.permission_overwrites?.find((p) => p.id === guild); // @everyone
        let allow = BigInt(old?.allow ?? "0");
        let deny = BigInt(old?.deny ?? "0");
        allow &= ~PERM.SEND;
        deny = name === "lock" ? deny | PERM.SEND : deny & ~PERM.SEND;
        await api(env, "PUT", `/channels/${channel}/permissions/${guild}`, { type: 0, allow: String(allow), deny: String(deny) }, reason);
        return finish(`${name === "lock" ? "Locked" : "Unlocked"} <#${channel}>.`);
      }
      default: // modlog
        await env.DB.prepare("INSERT INTO mod_config (guild_id, log_channel_id) VALUES (?, ?) ON CONFLICT (guild_id) DO UPDATE SET log_channel_id = excluded.log_channel_id")
          .bind(guild, o.channel).run();
        return `Moderation actions will be logged in <#${o.channel}>.`;
    }
  });
}
