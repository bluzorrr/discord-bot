/** /serverinfo and /membercount, open to every member. */
import { type Env, type Interaction, type Result, api, defer, sometimes } from "./discord.ts";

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

export const INFO_COMMANDS = ["serverinfo", "membercount"];
export const infoCommand = (env: Env, ctx: ExecutionContext, i: Interaction): Response | Promise<Response> =>
  defer(env, ctx, i, () => (i.data!.name === "serverinfo" ? serverInfo : memberCount)(env, i.guild_id!));
