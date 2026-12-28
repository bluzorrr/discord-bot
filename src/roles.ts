/** /addrole, /delrole, /moverole, /roleall and /rolebots. */
import { type Env, type Interaction, type Result, api, has, isOwner, ok, no, note, optionMap, DANGEROUS, PERM } from "./discord.ts";
import { gateway } from "./leveling.ts";

interface Role { id: string; name?: string; position: number; permissions: string; managed: boolean }
interface Guild { owner_id: string; roles: Role[] }

export const ROLE_COMMANDS = ["createrole", "deleterole", "addrole", "delrole", "moverole", "roleall", "rolebots"];

/** Lowest first. For equal positions Discord ranks the older (smaller) ID higher. */
const ordered = (roles: Role[]) => [...roles].sort((a, b) => a.position - b.position || (BigInt(b.id) > BigInt(a.id) ? 1 : -1));

export async function roleCommand(env: Env, i: Interaction): Promise<Result> {
  if (!has(env, i, PERM.MANAGE_ROLES)) return no("You need the Manage Roles permission.");
  const name = i.data!.name;
  const o = optionMap(i.data!.options);
  const guild = i.guild_id!;
  const reason = `Requested by ${i.member!.user.id}`;

  if (name === "createrole") {
    const color = o.color ? /^#?([0-9a-f]{6})$/i.exec(String(o.color).trim())?.[1] : undefined;
    if (o.color && !color) return no("The colour has to look like `#3fbfbb`.");
    const roleName = String(o.name).trim().slice(0, 100);
    if (!roleName) return no("Give the role a name.");
    // No permissions, so creating a role never hands anyone new power.
    const made = await api<{ id: string }>(env, "POST", `/guilds/${guild}/roles`, {
      name: roleName, permissions: "0", color: color ? parseInt(color, 16) : 0, hoist: o.hoist === "on", mentionable: o.mentionable === "on",
    }, reason);
    return ok(`Created <@&${made.id}>.`);
  }

  const info = await api<Guild>(env, "GET", `/guilds/${guild}`);
  const unlimited = isOwner(env, i) || info.owner_id === i.member!.user.id;
  const top = Math.max(0, ...info.roles.filter((r) => i.member!.roles.includes(r.id)).map((r) => r.position));
  const role = info.roles.find((r) => r.id === o.role);
  if (!role || role.id === guild) return no("Pick a real role, not @everyone.");
  if (role.managed && name !== "moverole") return no("That role belongs to a bot or an integration, so it can't be given out or deleted.");
  if (!unlimited && role.position >= top) return no("That role is equal to or above your highest role.");

  if (name === "deleterole") {
    await api(env, "DELETE", `/guilds/${guild}/roles/${role.id}`, undefined, reason);
    return ok(`Deleted the role **${(role.name ?? role.id).replaceAll("*", "\\*")}**.`);
  }

  if (name === "addrole" || name === "delrole") {
    await api(env, name === "addrole" ? "PUT" : "DELETE", `/guilds/${guild}/members/${o.user}/roles/${role.id}`, undefined, reason);
    return ok(name === "addrole" ? `Gave <@&${role.id}> to <@${o.user}>.` : `Removed <@&${role.id}> from <@${o.user}>.`);
  }

  if (name === "moverole") {
    const other = info.roles.find((r) => r.id === o.other);
    if (!other || other.id === guild || other.id === role.id) return no("Pick a different role to move it next to.");
    const above = o.where === "above";
    if (!unlimited && (above ? other.position >= top : other.position > top)) return no("You can't move a role to or above your highest role.");
    const list = ordered(info.roles.filter((r) => r.id !== guild && r.id !== role.id));
    list.splice(list.findIndex((r) => r.id === other.id) + (above ? 1 : 0), 0, role);
    const changes = list.map((r, n) => ({ id: r.id, position: n + 1, old: r.position })).filter((r) => r.position !== r.old);
    if (changes.length) await api(env, "PATCH", `/guilds/${guild}/roles`, changes.map(({ id, position }) => ({ id, position })), reason);
    return ok(`Moved <@&${role.id}> ${o.where} <@&${other.id}>.`);
  }

  // Bulk: never hand out moderation or admin power to everyone at once.
  if ((BigInt(role.permissions) & DANGEROUS) !== 0n) return no("That role has moderation or admin permissions, so I won't give it out in bulk.");
  try {
    await api(env, "GET", `/guilds/${guild}/members?limit=1`);
  } catch (err) {
    if (!String(err).includes(": 403 ")) throw err;
    return no("Turn on **Server Members Intent** under Bot in the Developer Portal, then try again.");
  }
  const started = await gateway(env).startBulk(guild, role.id, name === "rolebots", i.channel_id!);
  return started
    ? note(`Giving <@&${role.id}> to ${name === "rolebots" ? "all bots" : "everyone"}. This runs at about 10 members every 10 seconds, and I'll post here when it's done.`)
    : no("A bulk role job is already running in this server.");
}
