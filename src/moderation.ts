import { type Env, type Interaction, api, defer, reply, has, isOwner, ok, no, note, embeds, type Result, type User, avatarUrl, pager, optionMap, PERM } from "./discord.ts";

interface Role { id: string; position: number }

const PERMISSIONS: Record<string, bigint> = {
  ban: PERM.BAN, unban: PERM.BAN, kick: PERM.KICK,
  timeout: PERM.MODERATE, untimeout: PERM.MODERATE, warn: PERM.MODERATE, warnings: PERM.MODERATE, clearwarnings: PERM.MODERATE,
  purge: PERM.MANAGE_MESSAGES, slowmode: PERM.MANAGE_CHANNELS, lock: PERM.MANAGE_CHANNELS, unlock: PERM.MANAGE_CHANNELS,
  modlog: PERM.MANAGE_GUILD, modstats: PERM.MODERATE,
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

async function log(env: Env, i: Interaction, result: Result, reason?: string): Promise<void> {
  const row = await env.DB.prepare("SELECT log_channel_id FROM mod_config WHERE guild_id = ?").bind(i.guild_id).first<{ log_channel_id: string }>();
  if (!row) return;
  // A broken log channel must not make a finished action look failed.
  await api(env, "POST", `/channels/${row.log_channel_id}/messages`, {
    embeds: embeds({ kind: result.kind, text: `${result.text}${reason ? `\n**Reason:** ${reason}` : ""}\nBy <@${i.member!.user.id}>` }), allowed_mentions: { parse: [] },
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

const PAGE = 5;

export async function warningsPage(env: Env, guild: string, user: string, page: number): Promise<Result> {
  const count = (await env.DB.prepare("SELECT COUNT(*) AS n FROM cases WHERE guild_id = ? AND user_id = ? AND action = 'warn'").bind(guild, user).first<{ n: number }>())!.n;
  const pages = Math.max(1, Math.ceil(count / PAGE));
  const at = Math.min(Math.max(page, 0), pages - 1);
  const { results } = await env.DB.prepare("SELECT * FROM cases WHERE guild_id = ? AND user_id = ? AND action = 'warn' ORDER BY id DESC LIMIT ? OFFSET ?")
    .bind(guild, user, PAGE, at * PAGE).all<Case>();
  const info = await api<User>(env, "GET", `/users/${user}`);
  const list = results.map((w, n) =>
    `**${at * PAGE + n + 1}.** WARN (Case: ${w.id})\n> **Reason:** ${w.reason.slice(0, 300).replaceAll("\n", " ")}\n> **Moderator:** <@${w.mod_id}>\n> **Date:** <t:${w.created_at}:F>`);
  return {
    kind: "plain",
    title: `Warnings: ${info.username}`,
    text: list.join("\n\n") || "No warnings.",
    footer: `Page ${at + 1}/${pages}`,
    recent: at === 0 ? await recent(env, guild, user) : undefined,
    components: pager(at, pages, (p) => `warns:${user}:${p}`),
  };
}

export function warningsButton(env: Env, ctx: ExecutionContext, i: Interaction): Response {
  if (!has(env, i, PERM.MODERATE)) return reply("You don't have permission to use that.");
  const [, user, page] = i.data!.custom_id!.split(":");
  return defer(env, ctx, i, () => warningsPage(env, i.guild_id!, user, Number(page)), { button: true });
}

async function modStats(env: Env, guild: string, moderator: string): Promise<Result> {
  const rows: [string, string[]][] = [["Mutes", ["timeout"]], ["Bans", ["ban"]], ["Kicks", ["kick"]], ["Warns", ["warn"]], ["Total", ["timeout", "ban", "kick", "warn"]]];
  const periods: [string, number][] = [["last 7 days", now() - 7 * 86400], ["last 30 days", now() - 30 * 86400], ["all time", 0]];
  const { results } = await env.DB.prepare("SELECT action, created_at FROM cases WHERE guild_id = ? AND mod_id = ?").bind(guild, moderator).all<Case>();
  const info = await api<User>(env, "GET", `/users/${moderator}`);
  return {
    kind: "plain",
    text: "**Moderation Statistics**",
    author: { name: info.username, icon_url: avatarUrl(info) },
    fields: rows.flatMap(([label, actions]) => periods.map(([period, since]) => ({
      name: `${label} (${period}):`,
      value: String(results.filter((c) => actions.includes(c.action) && c.created_at >= since).length),
      inline: true,
    }))),
    footer: `ID: ${moderator}`,
    timestamp: new Date().toISOString(),
  };
}

export function moderationCommand(env: Env, ctx: ExecutionContext, i: Interaction): Response {
  const name = i.data!.name;
  if (PERMISSIONS[name] !== 0n && !has(env, i, PERMISSIONS[name])) return reply("You don't have permission to use that.");
  const o = optionMap(i.data!.options);
  const guild = i.guild_id!;
  const channel = i.channel_id!;
  const user: string = o.user ?? o.user_id;
  const reason: string = o.reason ?? "No reason given";

  const username = i.data!.resolved?.users?.[user]?.username;
  const who = username ? username.replace(/([_*~`|\\])/g, "\\$1") : `<@${user}>`;
  const did = (what: string) => `***Successfully ${what}${what.endsWith(".") ? "" : "."}***`;

  return defer(env, ctx, i, async () => {
    const finish = async (result: Result, why?: string) => {
      await log(env, i, result, why);
      return result;
    };
    /** Saves the case and reports it together with the user's recent history. */
    const record = async (text: string, data?: unknown) => {
      const id = await addCase(env, i, user, name, reason, data);
      const result = await finish(ok(`${text} (Case: ${id}).`), o.user || o.user_id ? reason : undefined);
      return { ...result, recent: await recent(env, guild, user, id) };
    };
    if (["ban", "kick", "timeout", "untimeout", "warn", "clearwarnings"].includes(name)) {
      const why = await blocked(env, i, user);
      if (why) return { ...no(why), recent: await recent(env, guild, user) };
    }

    switch (name) {
      case "ban":
        await api(env, "PUT", `/guilds/${guild}/bans/${user}`, { delete_message_seconds: (o.delete_days ?? 0) * 86400 }, reason);
        return record(did(`banned ${who}`));
      case "unban":
        await api(env, "DELETE", `/guilds/${guild}/bans/${user}`, undefined, reason);
        return record(did(`unbanned ${who}`));
      case "kick":
        await api(env, "DELETE", `/guilds/${guild}/members/${user}`, undefined, reason);
        return record(did(`kicked ${who}`));
      case "timeout": {
        const previous = await timeoutOf(env, guild, user);
        await api(env, "PATCH", `/guilds/${guild}/members/${user}`, { communication_disabled_until: new Date(Date.now() + o.minutes * 60_000).toISOString() }, reason);
        return record(did(`timed out ${who} for ${o.minutes} minutes`), { previous });
      }
      case "untimeout": {
        const previous = await timeoutOf(env, guild, user);
        if (!previous) return { ...no(`<@${user}> isn't timed out.`), recent: await recent(env, guild, user) };
        await api(env, "PATCH", `/guilds/${guild}/members/${user}`, { communication_disabled_until: null }, reason);
        return record(did(`removed the timeout from ${who}`), { previous });
      }
      case "warn":
        return record(did(`warned ${who}`));
      case "warnings":
        return warningsPage(env, guild, user, 0);
      case "modstats":
        return modStats(env, guild, user);
      case "clearwarnings": {
        const { results } = await env.DB.prepare("SELECT * FROM cases WHERE guild_id = ? AND user_id = ? AND action = 'warn'").bind(guild, user).all<Case>();
        if (!results.length) return note(`<@${user}> has no warnings.`);
        await env.DB.prepare("DELETE FROM cases WHERE guild_id = ? AND user_id = ? AND action = 'warn'").bind(guild, user).run();
        return record(did(`cleared ${results.length} warnings of ${who}`), results);
      }
      case "revert-case": {
        const result = await revert(env, i, o.case_id);
        return result.kind === "success" ? finish(result) : result;
      }
      case "purge": {
        const messages = await api<{ id: string }[]>(env, "GET", `/channels/${channel}/messages?limit=${o.amount}${i.prefix ? `&before=${i.prefix.messageId}` : ""}`);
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
        // Keep the bot able to answer in a channel it locks.
        if (name === "lock") {
          await api(env, "PUT", `/channels/${channel}/permissions/${env.DISCORD_APPLICATION_ID}`, { type: 1, allow: String(PERM.SEND) }, reason);
        }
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
