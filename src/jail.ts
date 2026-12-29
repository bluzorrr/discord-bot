/** /jail: swaps a member's roles for one that can only see the jail channel, and gives them back later. */
import { type Env, type Interaction, type Result, api, defer, reply, has, ok, no, note, send, optionMap, PERM, DANGEROUS } from "./discord.ts";
import { blocked, addCase, newCaseId, logCase } from "./moderation.ts";
import { gateway } from "./leveling.ts";

interface Role { id: string; position: number; permissions: string; managed: boolean }
interface Jail { role_id: string; channel_id: string }

const VIEW = 1n << 10n, TALK = (1n << 10n) | (1n << 11n) | (1n << 16n);
const config = (env: Env, guild: string) => env.DB.prepare("SELECT * FROM jail_config WHERE guild_id = ?").bind(guild).first<Jail>();

async function roleInfo(env: Env, guild: string) {
  const info = await api<{ owner_id: string; name: string; roles: Role[] }>(env, "GET", `/guilds/${guild}`);
  const me = await api<{ roles: string[] }>(env, "GET", `/guilds/${guild}/members/${env.DISCORD_APPLICATION_ID}`);
  const top = (ids: string[]) => Math.max(0, ...info.roles.filter((r) => ids.includes(r.id)).map((r) => r.position));
  const mine = top(me.roles);
  /** Roles I can take away and give back. */
  const movable = (id: string) => info.roles.some((r) => r.id === id && !r.managed && r.position < mine);
  return { ...info, top, movable, mine };
}

async function setup(env: Env, i: Interaction, wanted: { role?: string; channel?: string }): Promise<Result> {
  const guild = i.guild_id!;
  const { roles, mine } = await roleInfo(env, guild);
  const old = await config(env, guild);
  let role = wanted.role ?? (old && roles.some((r) => r.id === old.role_id) ? old.role_id : undefined);
  if (role) {
    const found = roles.find((r) => r.id === role);
    if (!found || role === guild || found.managed || found.position >= mine || BigInt(found.permissions) & DANGEROUS) {
      return no("Pick a plain role below mine, with no moderation permissions.");
    }
  } else role = (await api<{ id: string }>(env, "POST", `/guilds/${guild}/roles`, { name: "Jailed", permissions: "0" }, "Jail setup")).id;

  let channel = wanted.channel ?? old?.channel_id;
  const overwrites = [
    { id: guild, type: 0, deny: String(VIEW), allow: "0" },
    { id: role, type: 0, allow: String(TALK), deny: "0" },
    { id: env.DISCORD_APPLICATION_ID, type: 1, allow: String(TALK), deny: "0" },
  ];
  if (channel && !(await api(env, "GET", `/channels/${channel}`).then(() => true, () => false))) channel = undefined;
  if (channel) {
    for (const o of overwrites) await api(env, "PUT", `/channels/${channel}/permissions/${o.id}`, { type: o.type, allow: o.allow, deny: o.deny }, "Jail setup");
  } else channel = (await api<{ id: string }>(env, "POST", `/guilds/${guild}/channels`, { name: "jail", type: 0, permission_overwrites: overwrites }, "Jail setup")).id;

  await env.DB.prepare("INSERT OR REPLACE INTO jail_config (guild_id, role_id, channel_id) VALUES (?, ?, ?)").bind(guild, role, channel).run();
  // Hiding every other channel takes many requests, so the Gateway works through them.
  const list = await api<{ id: string }[]>(env, "GET", `/guilds/${guild}/channels`);
  await gateway(env).hideChannels(guild, role, list.map((c) => c.id).filter((id) => id !== channel));
  return ok(`Jail is ready: <@&${role}> can only see <#${channel}>. I'm hiding the other channels now, which can take a minute. Run this again after adding new channels.`);
}

async function tell(env: Env, user: string, text: string): Promise<boolean> {
  try {
    const channel = await api<{ id: string }>(env, "POST", "/users/@me/channels", { recipient_id: user });
    await send(env, "POST", `/channels/${channel.id}/messages`, note(text));
    return true;
  } catch (err) {
    console.error(err);
    return false;
  }
}

/** Gives a jailed member their roles back. */
export async function release(env: Env, i: Interaction, user: string): Promise<{ result: Result; roles: string[] }> {
  const guild = i.guild_id!;
  const fail = (text: string) => ({ result: no(text), roles: [] });
  const row = await env.DB.prepare("SELECT roles FROM jailed WHERE guild_id = ? AND user_id = ?").bind(guild, user).first<{ roles: string }>();
  if (!row) return fail(`<@${user}> isn't jailed.`);
  if (user === i.member!.user.id) return fail("You can't release yourself.");
  const saved: string[] = JSON.parse(row.roles);
  const info = await roleInfo(env, guild);
  // Releasing gives the old roles back, so those have to be below the person doing it.
  if (!has(env, i, 0n) && info.top(saved) >= info.top(i.member!.roles)) return fail("Their old roles are equal to or above yours.");
  const jail = await config(env, guild);
  try {
    const member = await api<{ roles: string[] }>(env, "GET", `/guilds/${guild}/members/${user}`);
    const roles = [...new Set([...member.roles.filter((r) => r !== jail?.role_id), ...saved.filter(info.movable)])];
    await api(env, "PATCH", `/guilds/${guild}/members/${user}`, { roles }, "Released from jail");
  } catch (err) {
    if (!String(err).includes(": 404 ")) throw err; // left the server: just forget them
  }
  await env.DB.prepare("DELETE FROM jailed WHERE guild_id = ? AND user_id = ?").bind(guild, user).run();
  return { result: ok(`Released <@${user}> from jail.`), roles: saved };
}

async function jail(env: Env, i: Interaction, user: string, reason: string): Promise<Result> {
  const guild = i.guild_id!;
  const set = await config(env, guild);
  const info = await roleInfo(env, guild);
  if (!set || !info.roles.some((r) => r.id === set.role_id)) return no("Set the jail up first with `/jail setup`.");
  const why = await blocked(env, i, user, true);
  if (why) return no(why);
  if (await env.DB.prepare("SELECT 1 FROM jailed WHERE guild_id = ? AND user_id = ?").bind(guild, user).first()) return no(`<@${user}> is already jailed.`);
  const member = await api<{ roles: string[] }>(env, "GET", `/guilds/${guild}/members/${user}`);
  const taken = member.roles.filter((r) => info.movable(r) && r !== set.role_id);
  // Saved first, so the roles can't be lost if something fails halfway.
  await env.DB.prepare("INSERT INTO jailed (guild_id, user_id, roles, reason, mod_id, at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(guild, user, JSON.stringify(taken), reason, i.member!.user.id, Math.floor(Date.now() / 1000)).run();
  try {
    await api(env, "PATCH", `/guilds/${guild}/members/${user}`, { roles: [...member.roles.filter((r) => !taken.includes(r)), set.role_id] }, reason);
  } catch (err) {
    await env.DB.prepare("DELETE FROM jailed WHERE guild_id = ? AND user_id = ?").bind(guild, user).run();
    throw err;
  }
  const id = newCaseId();
  await addCase(env, i, id, user, "jail", reason, { roles: taken }, null);
  const told = await tell(env, user, `You were **jailed** in **${info.name}**.\n**Reason:** ${reason}\nCase: ${id}`);
  const result = ok(`Jailed <@${user}> (Case: ${id}).${told ? "" : "\nI couldn't DM them."}`);
  await logCase(env, i, result, reason);
  return result;
}

export async function jailCommand(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  const guild = i.guild_id!;
  const sub = i.data!.options![0];
  const o = optionMap(sub.options);
  if (sub.name === "setup") {
    if (!has(env, i, PERM.MANAGE_GUILD) || !has(env, i, PERM.MANAGE_ROLES)) return reply("You need the Manage Server and Manage Roles permissions.");
    return defer(env, ctx, i, () => setup(env, i, o));
  }
  if (!has(env, i, PERM.MODERATE)) return reply("You don't have permission to use that.");
  if (sub.name === "list") {
    return defer(env, ctx, i, async (): Promise<Result> => {
      const { results } = await env.DB.prepare("SELECT * FROM jailed WHERE guild_id = ? ORDER BY at DESC LIMIT 20").bind(guild).all<{ user_id: string; mod_id: string; reason: string; at: number }>();
      const lines = results.map((r) => `<@${r.user_id}> by <@${r.mod_id}> <t:${r.at}:R>\n> ${r.reason.slice(0, 100).replaceAll("\n", " ")}`);
      return { kind: "plain", title: "Jailed members", text: lines.join("\n") || "Nobody is in jail." };
    });
  }
  const user: string = o.user;
  return defer(env, ctx, i, async () => {
    if (sub.name === "add") return jail(env, i, user, o.reason ?? "No reason given");
    const { result, roles } = await release(env, i, user);
    if (result.kind !== "success") return result;
    const id = newCaseId();
    await addCase(env, i, id, user, "unjail", o.reason ?? "No reason given", { roles }, null);
    await tell(env, user, "You were released from jail.");
    const done = ok(`Released <@${user}> from jail (Case: ${id}).`);
    await logCase(env, i, done, o.reason);
    return done;
  });
}

/** Leaving and rejoining doesn't get anyone out. */
export async function rejail(env: Env, guild: string, user: string): Promise<void> {
  const row = await env.DB.prepare("SELECT j.role_id FROM jailed d JOIN jail_config j ON j.guild_id = d.guild_id WHERE d.guild_id = ? AND d.user_id = ?")
    .bind(guild, user).first<{ role_id: string }>();
  if (row) await api(env, "PUT", `/guilds/${guild}/members/${user}/roles/${row.role_id}`, undefined, "Still jailed");
}
