/** Who may use b! commands where. */
import { type Env, type PrefixMessage, api } from "./discord.ts";

const bit = (n: number) => 1n << BigInt(n);
const ADMIN = bit(3);
const USE_COMMANDS = bit(31);
// Kick, ban, admin, manage server, manage messages, nicknames, time out.
const MODERATOR = bit(1) | bit(2) | ADMIN | bit(5) | bit(13) | bit(27) | bit(40);

interface Overwrite { id: string; allow: string; deny: string }
interface Channel { type: number; parent_id?: string; permission_overwrites?: Overwrite[] }

/** Returns the member's server permissions, and whether b! works for them in this channel. */
export async function access(env: Env, message: PrefixMessage): Promise<{ permissions: bigint; allowed: boolean }> {
  const guild = await api<{ owner_id: string; roles: { id: string; permissions: string }[] }>(env, "GET", `/guilds/${message.guild_id}`);
  const permissions = guild.owner_id === message.author.id ? ADMIN : guild.roles
    .filter((r) => r.id === message.guild_id || message.member.roles.includes(r.id))
    .reduce((all, r) => all | BigInt(r.permissions), 0n);
  if (message.author.id === env.OWNER_ID?.trim() || (permissions & MODERATOR) !== 0n) return { permissions, allowed: true };

  let channel = await api<Channel>(env, "GET", `/channels/${message.channel_id}`);
  // Threads take their permissions from the parent channel.
  if ([10, 11, 12].includes(channel.type)) channel = await api<Channel>(env, "GET", `/channels/${channel.parent_id}`);
  const overwrites = channel.permission_overwrites ?? [];
  const apply = (value: bigint, list: Overwrite[]) =>
    (value & ~list.reduce((all, o) => all | BigInt(o.deny), 0n)) | list.reduce((all, o) => all | BigInt(o.allow), 0n);
  let here = apply(permissions, overwrites.filter((o) => o.id === message.guild_id));
  here = apply(here, overwrites.filter((o) => o.id !== message.guild_id && message.member.roles.includes(o.id)));
  here = apply(here, overwrites.filter((o) => o.id === message.author.id));
  return { permissions, allowed: (here & USE_COMMANDS) !== 0n };
}
