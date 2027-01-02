/** Runs "b!command ..." chat messages through the same code as the slash commands. */
import { snipeCommand } from "./snipe.ts";
import { jailCommand } from "./jail.ts";
import { type Env, type Interaction, type Option, type PrefixMessage, type Result, api, send, no, sometimes, replyTo, has, PERM } from "./discord.ts";
import { catalog, type Opt } from "./commands.ts";
import { helpMenu, commandList } from "./help.ts";
import { basicsButton } from "./basics.ts";
import { lockdownCommand } from "./lockdown.ts";
import { noteCommand, showNotes } from "./notes.ts";
import { afkCommand, unafkCommand } from "./afk.ts";
import { remindButton } from "./remind.ts";
import { isOff, OFF_MESSAGE } from "./modules.ts";
import { moderationCommand, isModCommand } from "./moderation.ts";
import { levelingCommand } from "./leveling.ts";
import { access } from "./access.ts";
import { giveawayCommand } from "./giveaway.ts";
import { gifCommand } from "./gif.ts";
import { blacklistCommand } from "./blacklist.ts";
import { AREAS } from "./blocks.ts";
import { messageCommand, tint, MESSAGE_COMMANDS } from "./messages.ts";
import { infoCommand, INFO_COMMANDS } from "./info.ts";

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
    } else if (o.name === "reason" || o.name === "nickname" || o.name === "text") {
      value = words.slice(at).join(" ").slice(0, o.name === "nickname" ? 32 : o.name === "text" ? 500 : 400);
      at = words.length;
      options.push({ name: o.name, value });
      continue;
    } else if (o.choices) {
      value = (o.choices as { value: string }[]).find((c) => c.value === word.toLowerCase())?.value;
    } else if (o.name !== "user_id" || /^\d{17,20}$/.test(word)) value = word;
    if (value === undefined) return null;
    options.push({ name: o.name, value });
    at++;
  }
  return options;
}

/** A mention of a member, role or channel. */
function parseTarget(word: string | undefined): Option | null {
  const found = word?.match(/^<(@&|@!?|#)(\d{17,20})>$/);
  return found ? { name: found[1] === "@&" ? "role" : found[1] === "#" ? "channel" : "user", value: found[2] } : null;
}

export function parseBlacklist(words: string[]): Option[] | null {
  const [sub, area, ...rest] = words.map((w) => w.toLowerCase());
  const known = (AREAS as readonly string[]).includes(area);
  if (sub === "list") return area && !known ? null : [{ name: "list", options: area ? [{ name: "area", value: area }] : [] }];
  const target = parseTarget(rest[0]);
  return (sub === "add" || sub === "remove") && known && target ? [{ name: sub, options: [{ name: "area", value: area }, target] }] : null;
}

/** b!gw is typed differently from the slash command: the prize comes last, so it can contain spaces. */
export function parseGiveaway(words: string[]): Option[] | null {
  const sub = words[0]?.toLowerCase();
  let rest = words.slice(1);
  if (sub === "create") {
    const channel = rest[0]?.match(/^<#(\d{17,20})>$/)?.[1];
    if (channel) rest = rest.slice(1);
    const [duration, winners, ...prize] = rest;
    const n = Number(winners);
    if (!duration || !Number.isInteger(n) || n < 1 || n > 20 || !prize.length) return null;
    return [{ name: "create", options: [
      { name: "duration", value: duration }, { name: "winners", value: n }, { name: "prize", value: prize.join(" ") },
      ...(channel ? [{ name: "channel", value: channel }] : []),
    ] }];
  }
  if (sub === "template") return rest.length ? [{ name: "template", options: [{ name: "name", value: rest.join(" ") }] }] : null;
  if (sub === "delete" || sub === "reroll") {
    if (!rest[0]) return null;
    const n = Number(rest[1] ?? 1);
    if (sub === "reroll" && (!Number.isInteger(n) || n < 1 || n > 20)) return null;
    return [{ name: sub, options: [{ name: "giveaway", value: rest[0].toLowerCase() }, ...(sub === "reroll" ? [{ name: "winners", value: n }] : [])] }];
  }
  if (sub === "blacklists") return [{ name: "blacklists", options: [] }];
  if (sub === "blacklist") {
    const target = parseTarget(rest[0]);
    return target ? [{ name: "blacklist", options: [target] }] : null;
  }
  const role = sub === "host" && rest[0]?.toLowerCase() === "role" ? rest[1]?.match(/^(?:<@&(\d{17,20})>|(\d{17,20}))$/)?.slice(1).find(Boolean) : undefined;
  return role ? [{ name: "host", options: [{ name: "role", options: [{ name: "role", value: role }] }] }] : null;
}

export async function runPrefix(env: Env, message: PrefixMessage): Promise<void> {
  const words = message.content.slice(2).trim().split(/\s+/);
  const typed = words.shift()!.toLowerCase();
  const name = typed === "cmds" ? "commands" : typed;
  const command = catalog.find((c) => c.name === name);
  if (!command) return; // not one of ours
  // Members without moderation permissions are ignored where they can't use application commands.
  const { permissions, allowed } = await access(env, message);
  if (!allowed) return;
  const channel = `/channels/${message.channel_id}/messages`;
  const answer = async (result: Result) => void (await send(env, "POST", channel, await tint(env, message.guild_id, result)));

  if (await isOff(env, message.guild_id, name)) return answer(no(OFF_MESSAGE));

  if (command.module === "Verification" || name === "imagelink") {
    return answer(no(name === "imagelink" ? "Use `/imagelink` and attach your image." : `Use \`/${name}\` for this, so that only you see the answer.`));
  }

  if (name === "commands") return void (await api(env, "POST", channel, basicsButton(message.id)));
  if (name === "remind") return void (await api(env, "POST", channel, remindButton(message.id)));

  if (name === "help") {
    const found = catalog.find((c) => c.name === words[0]?.toLowerCase().replace(/^b!|^\//, ""));
    return answer(found ? helpMenu(found) : { ...commandList(), tip: sometimes(env) });
  }

  // These use boxes, menus and autocomplete, which only slash commands have.
  if (["embed", "set", "disable", "test", "reset", "honeypot", "application", "autoresponder", "starboard", "rate", "reminders"].includes(name)) return answer(no(`Use \`/${name}\` for this one.`));

  let options: Option[] | null;
  if (name === "gw") {
    options = parseGiveaway(words);
  } else if (name === "blacklist") {
    options = parseBlacklist(words);
  } else if (name === "send") {
    // Keep the text as typed, line breaks included.
    let text = message.content.slice(2).trim().slice(name.length).trim();
    const target = text.match(/^<#(\d{17,20})>\s*/);
    if (target) text = text.slice(target[0].length);
    options = text ? [{ name: "message", value: text.slice(0, 2000) }, ...(target ? [{ name: "channel", value: target[1] }] : [])] : null;
  } else if (name === "createrole") {
    // The name can have spaces; a colour may follow it.
    const color = words.length > 1 && /^#[0-9a-f]{6}$/i.test(words.at(-1)!) ? words.pop() : undefined;
    options = words.length ? [{ name: "name", value: words.join(" ").slice(0, 100) }, ...(color ? [{ name: "color", value: color }] : [])] : null;
  } else if (command.options[0]?.type === 1) {
    // A subcommand, or a group followed by its subcommand.
    let sub = command.options.find((o) => o.name === words[0]?.toLowerCase());
    let used = 1;
    const group = sub?.type === 2 ? sub : undefined;
    if (group) {
      const wanted = words[used++]?.toLowerCase();
      sub = group.options!.find((o) => o.name === wanted);
    }
    const inner = sub && parseArgs(sub.options!, words.slice(used));
    const picked = sub && inner ? { name: sub.name, options: inner } : null;
    options = picked && (group ? [{ name: group.name, options: [picked] }] : [picked]);
  } else {
    options = parseArgs(command.options, words);
  }
  if (!options) return answer(helpMenu(command));

  // A channel typed by hand has to belong to this server.
  const target = name === "gw" ? options[0].options?.find((o) => o.name === "channel")?.value : undefined;
  if (target) {
    const found = await api<{ guild_id?: string }>(env, "GET", `/channels/${target}`).catch(() => null);
    if (found?.guild_id !== message.guild_id) return answer(no("I can't find that channel in this server."));
  }

  const i: Interaction = {
    type: 2,
    token: "",
    guild_id: message.guild_id,
    channel_id: message.channel_id,
    prefix: { messageId: message.id },
    member: { user: { id: message.author.id }, roles: message.member.roles, permissions: String(permissions) },
    data: { name, options, resolved: { users: Object.fromEntries(message.mentions.map((u) => [u.id, u])) } },
  };
  // The list is private, so a typed b!notes gets a button instead.
  if (name === "notes") {
    if (!has(env, i, PERM.MODERATE)) return answer(no("You don't have permission to use that."));
    return void (await showNotes(env, message.channel_id, message.id, String(options[0].value)));
  }
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => pending.push(p) } as unknown as ExecutionContext;
  try {
    const response = name === "gw" ? await giveawayCommand(env, ctx, i)
      : name === "gif" ? await gifCommand(env, ctx, i)
      : name === "blacklist" ? await blacklistCommand(env, i)
      : name === "note" ? await noteCommand(env, i)
      : name === "lockdown" ? await lockdownCommand(env, ctx, i)
      : name === "afk" ? await afkCommand(env, i)
      : name === "unafk" ? await unafkCommand(env, i)
      : name === "snipe" ? await snipeCommand(env, ctx, i)
      : name === "jail" ? await jailCommand(env, ctx, i)
      : INFO_COMMANDS.includes(name) ? await infoCommand(env, ctx, i)
      : MESSAGE_COMMANDS.includes(name) ? await messageCommand(env, ctx, i)
      : isModCommand(name) ? await moderationCommand(env, ctx, i) : await levelingCommand(env, ctx, i);
    // With nothing left running, the response itself is the answer. Otherwise it is only the loading notice.
    if (!pending.length) {
      const { data } = (await response.json()) as { data: object };
      await api(env, "POST", channel, { ...data, ...replyTo(i) });
    }
    await Promise.all(pending);
  } catch (err) {
    console.error(err);
    await answer(no("Something went wrong. Please try again.")).catch(() => {});
  }
}
