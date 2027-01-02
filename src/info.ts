/** /serverinfo, /membercount, /userinfo and /avatar, open to every member. */
import { type Env, type Interaction, type Result, api, defer, embeds, has, no, note, optionMap, sometimes, PERM } from "./discord.ts";

interface Server {
  id: string; name: string; icon: string | null; owner_id: string; roles: unknown[];
  approximate_member_count: number; premium_subscription_count?: number; premium_tier: number;
}

const server = (env: Env, id: string) => api<Server>(env, "GET", `/guilds/${id}?with_counts=true`);
const icon = (s: Server) => (s.icon ? `https://cdn.discordapp.com/icons/${s.id}/${s.icon}.png?size=256` : undefined);
/** Every Discord ID carries the time it was made. */
const createdAt = (id: string) => Number((BigInt(id) >> 22n) + 1420070400000n) / 1000 | 0;

async function memberCount(env: Env, guild: string): Promise<Result> {
  const s = await server(env, guild);
  return { kind: "plain", title: s.name, text: `**Members:** ${s.approximate_member_count}`, thumb: icon(s), tip: sometimes(env) };
}

async function serverInfo(env: Env, guild: string): Promise<Result> {
  const s = await server(env, guild);
  const [channels, threads, owner] = await Promise.all([
    api<{ type: number }[]>(env, "GET", `/guilds/${guild}/channels`),
    api<{ threads: unknown[] }>(env, "GET", `/guilds/${guild}/threads/active`),
    api<{ username: string }>(env, "GET", `/users/${s.owner_id}`),
  ]);
  const count = (...types: number[]) => channels.filter((c) => types.includes(c.type)).length;
  const boosts = s.premium_subscription_count ?? 0;
  const made = /^\d{17,20}$/.test(s.id) ? createdAt(s.id) : 0;
  return {
    tip: sometimes(env),
    kind: "plain",
    title: s.name,
    text: `**Owner:** ${owner.username}\n**Members:** ${s.approximate_member_count}\n**Roles:** ${s.roles.length}`,
    thumb: icon(s),
    blocks: [
      `**Category Channels:** ${count(4)}\n**Text Channels:** ${count(0, 5)}\n**Voice Channels:** ${count(2, 13)}`,
      `**Threads:** ${threads.threads.length}`,
      `**Boost Count:** ${boosts} ${boosts === 1 ? "Boost" : "Boosts"} (Tier ${s.premium_tier})`,
    ],
    footer: `ID: ${s.id}\n-# Server Created <t:${made}:F> (<t:${made}:R>)`,
  };
}

interface Person { id: string; username: string; global_name?: string | null; avatar: string | null; bot?: boolean }
interface Member { nick?: string | null; avatar?: string | null; roles?: string[]; joined_at?: string; premium_since?: string | null }

const SHOWN_ROLES = 20;
/** Animated pictures have hashes starting a_. */
const picture = (path: string, hash: string) => `https://cdn.discordapp.com/${path}/${hash}.${hash.startsWith("a_") ? "gif" : "png"}?size=1024`;
const ownAvatar = (u: Person) => (u.avatar ? picture(`avatars/${u.id}`, u.avatar) : `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(u.id) >> 22n) % 6n)}.png`);
const when = (seconds: number) => `<t:${seconds}:D> (<t:${seconds}:R>)`;
const date = (iso: string) => when(Math.floor(Date.parse(iso) / 1000));

/** The person asked about, and their membership if they are in the server. */
async function lookUp(env: Env, guild: string, id: string): Promise<{ user: Person; member: Member | null; shown: string }> {
  const [user, member] = await Promise.all([
    api<Person>(env, "GET", `/users/${id}`),
    api<Member>(env, "GET", `/guilds/${guild}/members/${id}`).catch(() => null),
  ]);
  const shown = member?.avatar ? picture(`guilds/${guild}/users/${id}/avatars`, member.avatar) : ownAvatar(user);
  return { user, member, shown };
}

async function userInfo(env: Env, guild: string, id: string, staff: boolean): Promise<Result> {
  const { user, member, shown } = await lookUp(env, guild, id);
  const all = member ? await api<{ id: string; position: number }[]>(env, "GET", `/guilds/${guild}/roles`) : [];
  const roles = all.filter((r) => member!.roles?.includes(r.id)).sort((a, b) => b.position - a.position);
  const listed = roles.slice(0, SHOWN_ROLES).map((r) => `<@&${r.id}>`).join(" ") + (roles.length > SHOWN_ROLES ? ` and ${roles.length - SHOWN_ROLES} more` : "");
  return {
    tip: sometimes(env),
    kind: "plain",
    title: member?.nick ?? user.global_name ?? user.username,
    text: [`**User:** <@${id}> (${user.username})${user.bot ? " · bot" : ""}`, `**Account created:** ${when(createdAt(id))}`,
      member ? member.joined_at && `**Joined server:** ${date(member.joined_at)}` : "**Not in this server.**",
      member?.premium_since && `**Boosting since:** ${date(member.premium_since)}`].filter(Boolean).join("\n"),
    thumb: shown,
    blocks: member ? [`**Roles (${roles.length}):** ${listed || "None"}`] : [],
    footer: `ID: ${id}`,
    // The record is answered privately, so it isn't shown to the whole channel.
    ...(staff && { components: [{ type: 1, components: [{ type: 2, style: 2, label: "Moderation record", custom_id: `ui:record:${id}` }] }] }),
  };
}

async function avatar(env: Env, guild: string, id: string): Promise<Result> {
  const { user, member, shown } = await lookUp(env, guild, id);
  const links = [`[Open](${shown})`, ...(member?.avatar ? [`[Their global avatar](${ownAvatar(user)})`] : [])];
  return { tip: sometimes(env), kind: "plain", title: `${user.global_name ?? user.username}'s avatar`, text: links.join(" · "), image: shown };
}

/** The Moderation record button under /userinfo. */
export async function recordButton(env: Env, i: Interaction): Promise<Response> {
  const hidden = (result: Result) => Response.json({ type: 4, data: { flags: 64, embeds: embeds(result), allowed_mentions: { parse: [] } } });
  if (!has(env, i, PERM.MODERATE)) return hidden(no("Only moderators can see this."));
  const user = i.data!.custom_id!.split(":")[2];
  const { results } = await env.DB.prepare("SELECT action, expires_at FROM cases WHERE guild_id = ? AND user_id = ?").bind(i.guild_id, user).all<{ action: string; expires_at: number | null }>();
  const time = Math.floor(Date.now() / 1000);
  const warnings = results.filter((c) => c.action === "warn" && (!c.expires_at || c.expires_at > time)).length;
  return hidden(note(`**Record for <@${user}>**\nActive warnings: **${warnings}**\nCases on file: **${results.length}**`));
}

export const INFO_COMMANDS = ["serverinfo", "membercount", "userinfo", "avatar"];
export function infoCommand(env: Env, ctx: ExecutionContext, i: Interaction): Response | Promise<Response> {
  const name = i.data!.name, guild = i.guild_id!;
  const target = String(optionMap(i.data!.options).user ?? i.member!.user.id);
  return defer(env, ctx, i, () => name === "serverinfo" ? serverInfo(env, guild) : name === "membercount" ? memberCount(env, guild)
    : name === "avatar" ? avatar(env, guild, target) : userInfo(env, guild, target, has(env, i, PERM.MODERATE)));
}
