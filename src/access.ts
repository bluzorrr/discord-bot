/** Who may use b! commands where. */
import { type Env, type PrefixMessage, api } from "./discord.ts";

const bit = (n: number) => 1n << BigInt(n);
const ADMIN = bit(3);
const USE_COMMANDS = bit(31);
// Kick, ban, admin, manage server, manage messages, nicknames, time out.
const MODERATOR = bit(1) | bit(2) | ADMIN | bit(5) | bit(13) | bit(27) | bit(40);

interface Overwrite { id: string; allow: string; deny: string }
interface Channel { type: number; guild_id?: string; parent_id?: string; permission_overwrites?: Overwrite[] }

type Roles = { owner_id: string; roles: { id: string; permissions: string }[] };

const serverPermissions = (guild: Roles, id: string, user: string, roles: string[]) =>
  guild.owner_id === user ? ADMIN : guild.roles.filter((r) => r.id === id || roles.includes(r.id)).reduce((all, r) => all | BigInt(r.permissions), 0n);

/** What a member can do in one channel, or null if the channel isn't in this server. */
export async function channelPermissions(env: Env, guild: string, channelId: string, user: string, roles: string[], known?: bigint): Promise<bigint | null> {
  const permissions = known ?? serverPermissions(await api<Roles>(env, "GET", `/guilds/${guild}`), guild, user, roles);
  let channel = await api<Channel>(env, "GET", `/channels/${channelId}`);
  if (channel.guild_id && channel.guild_id !== guild) return null;
  // Threads take their permissions from the parent channel.
  if ([10, 11, 12].includes(channel.type)) channel = await api<Channel>(env, "GET", `/channels/${channel.parent_id}`);
  if ((permissions & ADMIN) !== 0n) return (1n << 53n) - 1n;
  const overwrites = channel.permission_overwrites ?? [];
  const apply = (value: bigint, list: Overwrite[]) =>
    (value & ~list.reduce((all, o) => all | BigInt(o.deny), 0n)) | list.reduce((all, o) => all | BigInt(o.allow), 0n);
  let here = apply(permissions, overwrites.filter((o) => o.id === guild));
  here = apply(here, overwrites.filter((o) => o.id !== guild && roles.includes(o.id)));
  return apply(here, overwrites.filter((o) => o.id === user));
}

/** Returns the member's server permissions, and whether b! works for them in this channel. */
export async function access(env: Env, message: PrefixMessage): Promise<{ permissions: bigint; allowed: boolean }> {
  const guild = await api<Roles>(env, "GET", `/guilds/${message.guild_id}`);
  const permissions = serverPermissions(guild, message.guild_id, message.author.id, message.member.roles);
  if (message.author.id === env.OWNER_ID?.trim() || (permissions & MODERATOR) !== 0n) return { permissions, allowed: true };
  const here = await channelPermissions(env, message.guild_id, message.channel_id, message.author.id, message.member.roles, permissions);
  return { permissions, allowed: here !== null && (here & USE_COMMANDS) !== 0n };
}
