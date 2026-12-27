/** Runs "b!command ..." chat messages through the same code as the slash commands. */
import { type Env, type Interaction, type Option, type PrefixMessage, type Result, api, send, no } from "./discord.ts";
import { catalog, type Opt } from "./commands.ts";
import { helpMenu, commandList } from "./help.ts";
import { moderationCommand, isModCommand } from "./moderation.ts";
import { levelingCommand } from "./leveling.ts";

/** Reads the words of a message into command options. Returns null if something needed is missing or wrong. */
export function parseArgs(wanted: Opt[], words: string[]): Option[] | null {
  const options: Option[] = [];
  let at = 0;
  for (const o of wanted) {
    const word = words[at];
    if (word === undefined) {
      if (o.required) return null;
      continue;
    }
    let value: string | number | undefined;
    if (o.type === 6) value = word.match(/^(?:<@!?(\d{17,20})>|(\d{17,20}))$/)?.slice(1).find(Boolean);
    else if (o.type === 7) value = word.match(/^<#(\d{17,20})>$/)?.[1];
    else if (o.type === 8) value = word.match(/^(?:<@&(\d{17,20})>|(\d{17,20}))$/)?.slice(1).find(Boolean);
    else if (o.type === 4) {
      const n = Number(word);
      if (Number.isInteger(n) && n >= ((o.min_value as number) ?? n) && n <= ((o.max_value as number) ?? n)) value = n;
    } else if (o.name === "reason") {
      value = words.slice(at).join(" ").slice(0, 400);
      at = words.length;
      options.push({ name: o.name, value });
      continue;
    } else if (o.name !== "user_id" || /^\d{17,20}$/.test(word)) value = word;
    if (value === undefined) return null;
    options.push({ name: o.name, value });
    at++;
  }
  return options;
}

/** b! messages carry roles but not permissions, so add them up from the server's roles. */
async function permissionsOf(env: Env, message: PrefixMessage): Promise<bigint> {
  const guild = await api<{ owner_id: string; roles: { id: string; permissions: string }[] }>(env, "GET", `/guilds/${message.guild_id}`);
  if (guild.owner_id === message.author.id) return 1n << 3n;
  return guild.roles
    .filter((r) => r.id === message.guild_id || message.member.roles.includes(r.id))
    .reduce((all, r) => all | BigInt(r.permissions), 0n);
}

export async function runPrefix(env: Env, message: PrefixMessage): Promise<void> {
  const words = message.content.slice(2).trim().split(/\s+/);
  const name = words.shift()!.toLowerCase();
  const command = catalog.find((c) => c.name === name);
  if (!command) return; // not one of ours
  const channel = `/channels/${message.channel_id}/messages`;
  const answer = async (result: Result) => void (await send(env, "POST", channel, result));

  if (name === "help") {
    const found = catalog.find((c) => c.name === words[0]?.toLowerCase().replace(/^b!|^\//, ""));
    return answer(found ? helpMenu(found) : commandList());
  }

  let options: Option[] | null;
  if (command.options[0]?.type === 1) {
    const sub = command.options.find((o) => o.name === words[0]?.toLowerCase());
    const inner = sub && parseArgs(sub.options!, words.slice(1));
    options = sub && inner ? [{ name: sub.name, options: inner }] : null;
  } else {
    options = parseArgs(command.options, words);
  }
  if (!options) return answer(helpMenu(command));

  const i: Interaction = {
    type: 2,
    token: "",
    guild_id: message.guild_id,
    channel_id: message.channel_id,
    prefix: { messageId: message.id },
    member: { user: { id: message.author.id }, roles: message.member.roles, permissions: String(await permissionsOf(env, message)) },
    data: { name, options, resolved: { users: Object.fromEntries(message.mentions.map((u) => [u.id, u])) } },
  };
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => pending.push(p) } as unknown as ExecutionContext;
  try {
    const response = isModCommand(name) ? moderationCommand(env, ctx, i) : await levelingCommand(env, ctx, i);
    // With nothing left running, the response itself is the answer. Otherwise it is only the loading notice.
    if (!pending.length) {
      const { data } = (await response.json()) as { data: { embeds: unknown[]; components?: unknown[] } };
      await api(env, "POST", channel, { embeds: data.embeds, components: data.components ?? [], allowed_mentions: { parse: [] } });
    }
    await Promise.all(pending);
  } catch (err) {
    console.error(err);
    await answer(no("Something went wrong. Please try again.")).catch(() => {});
  }
}
