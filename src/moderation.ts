import { type Env, type Interaction, api, defer, reply, has, isOwner, ok, no, note, embeds, type Result, optionMap, PERM } from "./discord.ts";

interface Role { id: string; position: number }

const PERMISSIONS: Record<string, bigint> = {
  ban: PERM.BAN, unban: PERM.BAN, kick: PERM.KICK,
  timeout: PERM.MODERATE, untimeout: PERM.MODERATE, warn: PERM.MODERATE, warnings: PERM.MODERATE, clearwarnings: PERM.MODERATE,
  purge: PERM.MANAGE_MESSAGES, slowmode: PERM.MANAGE_CHANNELS, lock: PERM.MANAGE_CHANNELS, unlock: PERM.MANAGE_CHANNELS,
  modlog: PERM.MANAGE_GUILD,
  "revert-case": 0n, // checked against the case's own action
};
export const isModCommand = (name: string) => name in PERMISSIONS;

/** Returns why the caller may not act on the target, or null if they may. */
async function blocked(env: Env, i: Interaction, target: string): Promise<string | null> {
  if (target === i.member!.user.id) return "You can't do that to yourself.";
  if (target === env.DISCORD_APPLICATION_ID) return "I can't do that to myself.";
  const guild = await api<{ owner_id: string; roles: Role[] }>(env, "GET", `/guilds/${i.guild_id}`);
  if (target === guild.owner_id) return "You can't do that to the server owner.";
  if (isOwner(env, i) || i.member!.user.id === guild.owner_id) return null;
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

async function log(env: Env, i: Interaction, result: Result): Promise<void> {
  const row = await env.DB.prepare("SELECT log_channel_id FROM mod_config WHERE guild_id = ?").bind(i.guild_id).first<{ log_channel_id: string }>();
  if (!row) return;
  // A broken log channel must not make a finished action look failed.
  await api(env, "POST", `/channels/${row.log_channel_id}/messages`, {
    embeds: embeds({ kind: result.kind, text: `${result.text}\nBy <@${i.member!.user.id}>` }), allowed_mentions: { parse: [] },
  }).catch((err) => console.error(err));
}

interface Case { id: number; guild_id: string; user_id: string; mod_id: string; action: string; reason: string; data: string | null; created_at: number }

const now = () => Math.floor(Date.now() / 1000);

async function addCase(env: Env, i: Interaction, user: string, action: string, reason: string, data: unknown = null): Promise<number> {
  const row = await env.DB.prepare("INSERT INTO cases (guild_id, user_id, mod_id, action, reason, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id")
    .bind(i.guild_id, user, i.member!.user.id, action, reason, data === null ? null : JSON.stringify(data), now()).first<{ id: number }>();
  return row!.id;
}

/** Lines describing what was done to this user in the last 24 hours, leaving out the case just made. */
async function recent(env: Env, guild: string, user: string, except = 0): Promise<string | undefined> {
  const { results } = await env.DB.prepare("SELECT * FROM cases WHERE guild_id = ? AND user_id = ? AND created_at > ? AND id != ? ORDER BY id DESC LIMIT 8")
    .bind(guild, user, now() - 86400, except).all<Case>();
  if (!results.length) return undefined;
  return results.map((c) => `**Case #${c.id}**: ${c.action} by <@${c.mod_id}> <t:${c.created_at}:R> (<t:${c.created_at}:f>)`).join("\n");
}

/** The member's current timeout, if one is still running. */
async function timeoutOf(env: Env, guild: string, user: string): Promise<string | null> {
  const member = await api<{ communication_disabled_until?: string | null }>(env, "GET", `/guilds/${guild}/members/${user}`);
  const until = member.communication_disabled_until;
  return until && Date.parse(until) > Date.now() ? until : null;
}

async function revert(env: Env, i: Interaction, id: number): Promise<Result> {
  const guild = i.guild_id!;
  const found = await env.DB.prepare("SELECT * FROM cases WHERE id = ? AND guild_id = ?").bind(id, guild).first<Case>();
  if (!found) return no(`There is no case #${id}.`);
  const user = found.user_id;
  if (!has(env, i, PERMISSIONS[found.action])) return no(`You need the permission to ${found.action} to revert this case.`);
  const why = await blocked(env, i, user);
  if (why) return no(why);

  // Undoing an older ban or timeout would also undo whatever came after it.
  const family = ["ban", "unban"].includes(found.action) ? ["ban", "unban"] : ["timeout", "untimeout"].includes(found.action) ? ["timeout", "untimeout"] : null;
  if (family) {
    const later = await env.DB.prepare("SELECT id FROM cases WHERE guild_id = ? AND user_id = ? AND id > ? AND action IN (?, ?) ORDER BY id DESC LIMIT 1")
      .bind(guild, user, id, ...family).first<{ id: number }>();
    if (later) return no(`Revert case #${later.id} first, because it came after this one.`);
  }

  const reason = `Reverting case #${id}`;
  const data = found.data ? JSON.parse(found.data) : null;
  let outcome = "";
  switch (found.action) {
    case "ban":
      try {
        await api(env, "DELETE", `/guilds/${guild}/bans/${user}`, undefined, reason);
      } catch (err) {
        if (!String(err).includes(": 404 ")) throw err; // already unbanned
      }
      outcome = `<@${user}> is unbanned. Deleted messages can't be restored.`;
      break;
    case "unban":
      await api(env, "PUT", `/guilds/${guild}/bans/${user}`, {}, reason);
      outcome = `<@${user}> is banned again.`;
      break;
    case "timeout":
    case "untimeout": {
      const previous = data?.previous && Date.parse(data.previous) > Date.now() ? data.previous : null;
      await api(env, "PATCH", `/guilds/${guild}/members/${user}`, { communication_disabled_until: previous }, reason);
      outcome = previous ? `<@${user}>'s earlier timeout is back.` : `<@${user}> has no timeout now.`;
      break;
    }
    case "kick":
      outcome = `A kick can't be undone, so send <@${user}> a new invite.`;
      break;
    case "clearwarnings":
      for (const w of (data ?? []) as Case[]) {
        await env.DB.prepare("INSERT OR IGNORE INTO cases (id, guild_id, user_id, mod_id, action, reason, created_at) VALUES (?, ?, ?, ?, 'warn', ?, ?)")
          .bind(w.id, guild, user, w.mod_id, w.reason, w.created_at).run();
      }
      outcome = `Restored the warnings of <@${user}>.`;
      break;
    default:
      outcome = `Removed the warning from <@${user}>.`;
  }
  await env.DB.prepare("DELETE FROM cases WHERE id = ?").bind(id).run();
  return ok(`Case #${id} (${found.action}) reverted and deleted. ${outcome}`);
}

export function moderationCommand(env: Env, ctx: ExecutionContext, i: Interaction): Response {
  const name = i.data!.name;
  if (PERMISSIONS[name] !== 0n && !has(env, i, PERMISSIONS[name])) return reply("You don't have permission to use that.");
  const o = optionMap(i.data!.options);
  const guild = i.guild_id!;
  const channel = i.channel_id!;
  const user: string = o.user ?? o.user_id;
  const reason: string = o.reason ?? "No reason given";

  return defer(env, ctx, i, async () => {
    const finish = async (result: Result) => {
      await log(env, i, result);
      return result;
    };
    /** Saves the case and reports it together with the user's recent history. */
    const record = async (text: string, data?: unknown) => {
      const id = await addCase(env, i, user, name, reason, data);
      const result = await finish(ok(`${text}\nCase #${id}`));
      return { ...result, recent: await recent(env, guild, user, id) };
    };
    if (["ban", "kick", "timeout", "untimeout", "warn", "clearwarnings"].includes(name)) {
      const why = await blocked(env, i, user);
      if (why) return { ...no(why), recent: await recent(env, guild, user) };
    }

    switch (name) {
      case "ban":
        await api(env, "PUT", `/guilds/${guild}/bans/${user}`, { delete_message_seconds: (o.delete_days ?? 0) * 86400 }, reason);
        return record(`Banned <@${user}>: ${reason}`);
      case "unban":
        await api(env, "DELETE", `/guilds/${guild}/bans/${user}`, undefined, reason);
        return record(`Unbanned <@${user}>.`);
      case "kick":
        await api(env, "DELETE", `/guilds/${guild}/members/${user}`, undefined, reason);
        return record(`Kicked <@${user}>: ${reason}`);
      case "timeout": {
        const previous = await timeoutOf(env, guild, user);
        await api(env, "PATCH", `/guilds/${guild}/members/${user}`, { communication_disabled_until: new Date(Date.now() + o.minutes * 60_000).toISOString() }, reason);
        return record(`Timed out <@${user}> for ${o.minutes} minutes: ${reason}`, { previous });
      }
      case "untimeout": {
        const previous = await timeoutOf(env, guild, user);
        if (!previous) return { ...no(`<@${user}> isn't timed out.`), recent: await recent(env, guild, user) };
        await api(env, "PATCH", `/guilds/${guild}/members/${user}`, { communication_disabled_until: null }, reason);
        return record(`Removed the timeout from <@${user}>.`, { previous });
      }
      case "warn":
        return record(`Warned <@${user}>: ${reason}`);
      case "warnings": {
        const { results } = await env.DB.prepare("SELECT * FROM cases WHERE guild_id = ? AND user_id = ? AND action = 'warn' ORDER BY id DESC LIMIT 10")
          .bind(guild, user).all<Case>();
        const history = await recent(env, guild, user);
        if (!results.length) return note(`<@${user}> has no warnings.`, history);
        return note(results.map((w) => `**Case #${w.id}** <t:${w.created_at}:d> by <@${w.mod_id}>: ${w.reason.slice(0, 150)}`).join("\n"), history);
      }
      case "clearwarnings": {
        const { results } = await env.DB.prepare("SELECT * FROM cases WHERE guild_id = ? AND user_id = ? AND action = 'warn'").bind(guild, user).all<Case>();
        if (!results.length) return note(`<@${user}> has no warnings.`);
        await env.DB.prepare("DELETE FROM cases WHERE guild_id = ? AND user_id = ? AND action = 'warn'").bind(guild, user).run();
        return record(`Cleared ${results.length} warnings of <@${user}>.`, results);
      }
      case "revert-case": {
        const result = await revert(env, i, o.case_id);
        return result.kind === "success" ? finish(result) : result;
      }
      case "purge": {
        const messages = await api<{ id: string }[]>(env, "GET", `/channels/${channel}/messages?limit=${o.amount}`);
        // Discord only bulk-deletes messages younger than 14 days; the ID holds the creation time.
        const cutoff = Date.now() - 14 * 86400_000 + 60_000;
        const ids = messages.map((m) => m.id).filter((id) => Number(BigInt(id) >> 22n) + 1420070400000 > cutoff);
        if (ids.length === 1) await api(env, "DELETE", `/channels/${channel}/messages/${ids[0]}`, undefined, reason);
        else if (ids.length) await api(env, "POST", `/channels/${channel}/messages/bulk-delete`, { messages: ids }, reason);
        return finish(ok(`Deleted ${ids.length} messages in <#${channel}>.`));
      }
      case "slowmode":
        await api(env, "PATCH", `/channels/${channel}`, { rate_limit_per_user: o.seconds }, reason);
        return finish(ok(o.seconds ? `Slowmode in <#${channel}> is now ${o.seconds}s.` : `Slowmode is off in <#${channel}>.`));
      case "lock":
      case "unlock": {
        const info = await api<{ permission_overwrites?: { id: string; allow: string; deny: string }[] }>(env, "GET", `/channels/${channel}`);
        const old = info.permission_overwrites?.find((p) => p.id === guild); // @everyone
        let allow = BigInt(old?.allow ?? "0");
        let deny = BigInt(old?.deny ?? "0");
        allow &= ~PERM.SEND;
        deny = name === "lock" ? deny | PERM.SEND : deny & ~PERM.SEND;
        await api(env, "PUT", `/channels/${channel}/permissions/${guild}`, { type: 0, allow: String(allow), deny: String(deny) }, reason);
        return finish(ok(`${name === "lock" ? "Locked" : "Unlocked"} <#${channel}>.`));
      }
      default: // modlog
        await env.DB.prepare("INSERT INTO mod_config (guild_id, log_channel_id) VALUES (?, ?) ON CONFLICT (guild_id) DO UPDATE SET log_channel_id = excluded.log_channel_id")
          .bind(guild, o.channel).run();
        return ok(`Moderation actions will be logged in <#${o.channel}>.`);
    }
  });
}
