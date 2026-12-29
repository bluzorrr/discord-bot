/** Custom embeds, welcome and boost messages, /send and /variables. */
import { type Env, type Interaction, type Option, type Result, type User, api, avatarUrl, embeds, defer, reply, has, ok, no, note, optionMap, PERM } from "./discord.ts";
import { channelPermissions } from "./access.ts";
import { gateway } from "./leveling.ts";
import { menuRows, type Menu } from "./rolemenu.ts";

export interface Custom {
  title?: string; description?: string; color?: number; author?: { name?: string; icon?: string };
  footer?: { text?: string; icon?: string }; image?: string; thumbnail?: string; timestamp?: boolean;
  menu?: Menu;
  /** Applications offered in a dropdown under this embed. */
  apps?: string[];
}
export type Greeting = "greet" | "boost";
interface Server { id: string; name: string; icon: string | null; approximate_member_count: number; premium_subscription_count?: number; premium_tier: number; owner_id: string }

export const MESSAGE_COMMANDS = ["embed", "set", "disable", "test", "reset", "send", "variables"];
const MENTION_EVERYONE = 1n << 17n;
const VIEW_AND_SEND = (1n << 10n) | (1n << 11n); // not PERM: discord.ts imports this file, so it may not be ready yet
const MAX_EMBEDS = 50;
const SEND_COOLDOWN = 5 * 60_000;

// --- variables

const VARIABLES: [string, string][] = [
  ["user", "mentions the member"], ["user_name", "their username"], ["user_id", "their ID"], ["user_avatar", "their avatar link"],
  ["server_name", "the server's name"], ["server_id", "the server's ID"], ["server_icon", "the server icon link"],
  ["server_membercount", "how many members"], ["server_membercount_ordinal", "like 100th"],
  ["server_boostcount", "how many boosts"], ["server_boostlevel", "the boost tier"],
  ["server_owner", "mentions the owner"], ["newline", "starts a new line"],
];

const ordinal = (n: number) => `${n}${[, "st", "nd", "rd"][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] ?? "th"}`;

export const server = (env: Env, guild: string) => api<Server>(env, "GET", `/guilds/${guild}?with_counts=true`);

/** Returns a function that fills in {variables}. It passes over the text once, so a value can't smuggle in another. */
export function filler(user: User, s: Server): (text: string) => string {
  const values: Record<string, string> = {
    user: `<@${user.id}>`, user_name: user.username, user_id: user.id, user_avatar: avatarUrl(user),
    server: s.name, server_name: s.name, server_id: s.id,
    server_icon: s.icon ? `https://cdn.discordapp.com/icons/${s.id}/${s.icon}.png?size=256` : "",
    server_membercount: String(s.approximate_member_count), server_membercount_ordinal: ordinal(s.approximate_member_count),
    server_boostcount: String(s.premium_subscription_count ?? 0), server_boostlevel: String(s.premium_tier),
    server_owner: `<@${s.owner_id}>`, newline: "\n",
  };
  return (text) => text.replace(/\\n/g, "\n").replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all);
}

/** The Discord embed for a saved one, or null if there is nothing in it to show. */
export function render(data: Custom, fill: (text: string) => string): Record<string, unknown> | null {
  const text = (value: string | undefined, max: number) => (value ? fill(value).slice(0, max) || undefined : undefined);
  const link = (value: string | undefined) => {
    const url = value ? fill(value).trim() : "";
    return /^https?:\/\/\S+$/.test(url) ? url : undefined;
  };
  const title = text(data.title, 256), description = text(data.description, 4096);
  const author = text(data.author?.name, 256), footer = text(data.footer?.text, 2048);
  const image = link(data.image), thumbnail = link(data.thumbnail);
  if (!title && !description && !author && !footer && !image && !thumbnail) return null;
  return {
    title, description, color: data.color ?? 0x2b2d31,
    ...(author && { author: { name: author, icon_url: link(data.author?.icon) } }),
    ...(footer && { footer: { text: footer, icon_url: link(data.footer?.icon) } }),
    ...(image && { image: { url: image } }),
    ...(thumbnail && { thumbnail: { url: thumbnail } }),
    ...(data.timestamp && { timestamp: new Date().toISOString() }),
  };
}

// --- storage

export async function load(env: Env, guild: string, name: string): Promise<Custom | null> {
  const row = await env.DB.prepare("SELECT data FROM embeds WHERE guild_id = ? AND name = ?").bind(guild, name.toLowerCase()).first<{ data: string }>();
  return row ? (JSON.parse(row.data) as Custom) : null;
}
export const save = (env: Env, guild: string, name: string, data: Custom) =>
  env.DB.prepare("INSERT OR REPLACE INTO embeds (guild_id, name, data) VALUES (?, ?, ?)").bind(guild, name, JSON.stringify(data)).run();
const names = async (env: Env, guild: string) =>
  (await env.DB.prepare("SELECT name FROM embeds WHERE guild_id = ? ORDER BY name").bind(guild).all<{ name: string }>()).results.map((r) => r.name);
const greeting = (env: Env, guild: string, kind: Greeting) =>
  env.DB.prepare("SELECT channel_id, message FROM greetings WHERE guild_id = ? AND kind = ?").bind(guild, kind).first<{ channel_id: string | null; message: string | null }>();

/** A message's text with {embed:name} swapped for the saved embed. */
export async function compose(env: Env, guild: string, message: string, fill: (text: string) => string) {
  const wanted: string[] = [];
  const rest = message.replace(/\{embed:([\w-]+)\}/gi, (_, name) => (wanted.push(name), ""));
  const found: object[] = [];
  const missing: string[] = [];
  const used: { name: string; data: Custom }[] = [];
  for (const name of wanted.slice(0, 3)) {
    const data = await load(env, guild, name);
    const made = data && render(data, fill);
    if (made) (found.push(made), used.push({ name, data: data! })); else missing.push(name);
  }
  return { content: fill(rest).trim().slice(0, 2000), embeds: found, missing, components: menuRows(used), names: used.map((u) => u.name.toLowerCase()) };
}

/** Brings messages already sent with /send up to date after their embed changes. */
export async function refreshPosts(env: Env, guild: string, name: string): Promise<void> {
  try {
    const { results } = await env.DB.prepare("SELECT * FROM embed_posts WHERE guild_id = ? AND instr(names, ?) > 0 ORDER BY rowid DESC LIMIT 5")
      .bind(guild, ` ${name.toLowerCase()} `).all<{ channel_id: string; message_id: string; template: string; user: string }>();
    if (!results.length) return;
    const s = await server(env, guild);
    for (const p of results) {
      const made = await compose(env, guild, p.template, filler(JSON.parse(p.user) as User, s));
      if (!made.content && !made.embeds.length) continue;
      try {
        await api(env, "PATCH", `/channels/${p.channel_id}/messages/${p.message_id}`, { content: made.content, embeds: made.embeds, components: made.components, allowed_mentions: { parse: [] } });
      } catch (err) {
        console.error(err);
        if (String(err).includes(": 404 ")) await env.DB.prepare("DELETE FROM embed_posts WHERE message_id = ?").bind(p.message_id).run();
      }
    }
  } catch (err) {
    console.error(err);
  }
}

/** Sends the welcome or boost message. Returns why it couldn't, or null. */
export async function greet(env: Env, guild: string, kind: Greeting, user: User): Promise<string | null> {
  const set = await greeting(env, guild, kind);
  if (!set?.channel_id) return `Set a channel first with \`/set ${kind} channel\`.`;
  if (!set.message) return `Set a message first with \`/set ${kind} message\`.`;
  const made = await compose(env, guild, set.message, filler(user, await server(env, guild)));
  if (!made.content && !made.embeds.length) return "That message comes out empty. Check the embed name and that the embed has something in it.";
  try {
    await api(env, "POST", `/channels/${set.channel_id}/messages`, {
      content: made.content, embeds: made.embeds, components: made.components, allowed_mentions: { parse: ["roles"], users: [user.id] },
    });
  } catch (err) {
    console.error(err);
    return `I couldn't post in <#${set.channel_id}>. Let me view it, send messages and embed links there.`;
  }
  return made.missing.length ? `Sent, but I couldn't show the embed ${made.missing.map((m) => `\`${m}\``).join(", ")}.` : null;
}

// --- the editor

const FIELDS = ["title", "description", "author", "footer", "color", "thumbnail", "image"] as const;
type Field = (typeof FIELDS)[number];
const button = (style: number, label: string, custom_id: string) => ({ type: 2, style, label, custom_id });
const row = (...components: object[]) => ({ type: 1, components });
const capital = (s: string) => s[0].toUpperCase() + s.slice(1);

async function editor(env: Env, i: Interaction, name: string, data: Custom, type: 4 | 7): Promise<Response> {
  const made = render(data, filler(await api<User>(env, "GET", `/users/${i.member!.user.id}`), await server(env, i.guild_id!)));
  return Response.json({ type, data: {
    content: `Editing embed **${name}**. Variables work in every field, see \`/variables\`.`,
    embeds: [made ?? { description: "*This embed is empty. Use the buttons below.*", color: data.color ?? 0x2b2d31 }],
    components: [
      row(...FIELDS.slice(0, 5).map((f) => button(2, capital(f), `em:${f}:${name}`))),
      row(button(2, "Thumbnail", `em:thumbnail:${name}`), button(2, "Image", `em:image:${name}`), button(2, `Timestamp: ${data.timestamp ? "on" : "off"}`, `em:timestamp:${name}`)),
      row(button(1, "Role menu", `em:menu:${name}`), button(1, "Application menu", `em:apps:${name}`)),
    ],
    allowed_mentions: { parse: [] },
  } });
}

function form(name: string, field: Field, data: Custom): Response {
  const input = (custom_id: string, label: string, value: string | undefined, max: number, long = false) =>
    row({ type: 4, style: long ? 2 : 1, custom_id, label, max_length: max, required: false, ...(value && { value }) });
  const inputs = {
    title: () => [input("v", "Title (empty removes it)", data.title, 256)],
    description: () => [input("v", "Description", data.description, 4000, true)],
    author: () => [input("v", "Author name", data.author?.name, 256), input("icon", "Author icon link, or {user_avatar}", data.author?.icon, 500)],
    footer: () => [input("v", "Footer text", data.footer?.text, 2000, true), input("icon", "Footer icon link, or {server_icon}", data.footer?.icon, 500)],
    color: () => [input("v", "Hex color, like #ff0000", data.color === undefined ? undefined : `#${data.color.toString(16).padStart(6, "0")}`, 7)],
    thumbnail: () => [input("v", "Image link, or {user_avatar}", data.thumbnail, 500)],
    image: () => [input("v", "Image link (try /imagelink)", data.image, 500)],
  }[field]();
  return Response.json({ type: 9, data: { custom_id: `em:save:${name}:${field}`, title: `Edit ${field}`, components: inputs } });
}

/** Buttons and forms whose IDs start with em: */
export async function embedComponent(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  const [, action, name, field] = i.data!.custom_id!.split(":");
  const guild = i.guild_id!;
  const quiet = (result: Result) => Response.json({ type: 4, data: { embeds: embeds(result), flags: 64 } });
  if (!has(env, i, PERM.MANAGE_MESSAGES | PERM.MANAGE_GUILD)) return quiet(no("You don't have permission to use that."));

  if (action === "reset") {
    if (!has(env, i, PERM.MANAGE_GUILD)) return quiet(no("You need the Manage Server permission."));
    await env.DB.prepare("DELETE FROM embeds WHERE guild_id = ?").bind(guild).run();
    return Response.json({ type: 7, data: { embeds: embeds(ok("Deleted all of this server's embeds.")), components: [] } });
  }
  const data = await load(env, guild, name);
  if (!data) return quiet(no("That embed no longer exists."));
  if ((FIELDS as readonly string[]).includes(action)) return form(name, action as Field, data);
  if (action === "timestamp") {
    data.timestamp = !data.timestamp;
  } else {
    const typed: Record<string, string> = Object.fromEntries((i.data!.components ?? []).flatMap((c) => c.components).map((c) => [c.custom_id, c.value.trim()]));
    const value = typed.v || undefined;
    const icon = typed.icon || undefined;
    const isLink = (v?: string) => !v || /^(https?:\/\/\S+|\{(user_avatar|server_icon)\})$/.test(v);
    if (field === "color") {
      const hex = value ? /^#?([0-9a-f]{6})$/i.exec(value)?.[1] : undefined;
      if (value && !hex) return quiet(no("The color has to look like `#ff0000`."));
      data.color = hex ? parseInt(hex, 16) : undefined;
    } else if (field === "title" || field === "description") {
      data[field] = value;
    } else if (field === "author" || field === "footer") {
      if (!isLink(icon)) return quiet(no("The icon has to be a link starting with https, or a variable like `{user_avatar}`."));
      if (field === "author") data.author = { name: value, icon };
      else data.footer = { text: value, icon };
    } else if (field === "image" || field === "thumbnail") {
      if (!isLink(value)) return quiet(no("That has to be a link starting with https, or a variable like `{user_avatar}`."));
      data[field] = value;
    }
  }
  await save(env, guild, name, data);
  ctx.waitUntil(refreshPosts(env, guild, name));
  return editor(env, i, name, data, i.message ? 7 : 4);
}

export async function embedAutocomplete(env: Env, i: Interaction): Promise<Response> {
  const focused = (list: Option[] = []): Option | undefined => list.flatMap((o) => (o.focused ? [o] : focused(o.options) ? [focused(o.options)!] : []))[0];
  const typed = String(focused(i.data!.options)?.value ?? "").toLowerCase();
  const all = moderator(env, i) ? await names(env, i.guild_id!) : [];
  return Response.json({ type: 8, data: { choices: all.filter((n) => n.includes(typed)).slice(0, 25).map((n) => ({ name: n, value: n })) } });
}

// Any moderation permission will do for /send and /variables. A function, so PERM is only read once everything has loaded.
const moderator = (env: Env, i: Interaction) =>
  has(env, i, PERM.KICK | PERM.BAN | PERM.MANAGE_GUILD | PERM.MANAGE_MESSAGES | PERM.MODERATE);

// --- commands

export async function messageCommand(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  const name = i.data!.name;
  const guild = i.guild_id!;
  const needsServer = name === "set" || name === "disable" || name === "test" || name === "reset";
  if (name === "send" || name === "variables") {
    if (!moderator(env, i)) return reply("Only moderators can use this.");
  } else if (!has(env, i, needsServer ? PERM.MANAGE_GUILD : PERM.MANAGE_MESSAGES | PERM.MANAGE_GUILD)) {
    return reply(needsServer ? "You need the Manage Server permission." : "You need the Manage Messages permission.");
  }
  if (name === "variables") {
    return defer(env, ctx, i, async () => ({
      kind: "plain", title: "Variables",
      text: VARIABLES.map(([v, what]) => `\`{${v}}\` ${what}`).join("\n"),
      blocks: ["`{embed:name}` adds one of your saved embeds to a welcome, boost or `/send` message."],
      footer: "Use them in embeds, welcome and boost messages, and /send",
    }));
  }
  if (name === "send") return send(env, ctx, i);

  const first = i.data!.options![0];
  if (name === "reset") {
    return Response.json({ type: 4, data: {
      embeds: embeds(note("This deletes **every** custom embed in this server. It can't be undone.")),
      components: [row(button(4, "Delete all embeds", "em:reset:all"))],
    } });
  }
  if (name === "test") {
    const kind = first.name as Greeting;
    return defer(env, ctx, i, async () => {
      const why = await greet(env, guild, kind, await api<User>(env, "GET", `/users/${i.member!.user.id}`));
      if (why) return no(why);
      const hint = kind === "boost" ? "\nReal ones need Discord's boost notices turned on (Server Settings, Engagement)."
        : (await gateway(env).seesJoins()) ? "" : "\n**Real joins won't work yet:** turn on Server Members Intent in the Developer Portal, then open `/register`.";
      return ok(`Sent a test ${kind === "greet" ? "welcome" : "boost"} message.${hint}`);
    });
  }
  if (name === "disable") {
    const kind = first.name as Greeting;
    const label = kind === "greet" ? "Welcome" : "Boost";
    // Only the channel is cleared, so the written message is still there when it's turned back on.
    const { meta } = await env.DB.prepare("UPDATE greetings SET channel_id = NULL WHERE guild_id = ? AND kind = ? AND channel_id IS NOT NULL").bind(guild, kind).run();
    return reply(meta.changes ? `${label} messages are off. Turn them back on with \`/set ${kind} channel\`.` : `${label} messages are already off.`, "success");
  }
  if (name === "set") {
    if (first.name === "custom") {
      const text = String(optionMap(first.options![0].options).color).trim();
      const hex = /^#?([0-9a-f]{6})$/i.exec(text)?.[1];
      if (!hex && text.toLowerCase() !== "reset") return reply("Write the color like `#ff0000`, or `reset`.");
      if (hex) await env.DB.prepare("INSERT OR REPLACE INTO guild_style (guild_id, color) VALUES (?, ?)").bind(guild, parseInt(hex, 16)).run();
      else await env.DB.prepare("DELETE FROM guild_style WHERE guild_id = ?").bind(guild).run();
      return reply(hex ? `My boards and lists here will use \`#${hex}\`.` : "Back to my usual colors.", "success");
    }
    const kind = first.name as Greeting;
    const sub = first.options![0];
    const o = optionMap(sub.options);
    const put = (column: "channel_id" | "message", value: string) =>
      env.DB.prepare(`INSERT INTO greetings (guild_id, kind, ${column}) VALUES (?, ?, ?) ON CONFLICT (guild_id, kind) DO UPDATE SET ${column} = excluded.${column}`).bind(guild, kind, value).run();
    const label = kind === "greet" ? "Welcome" : "Boost";
    if (sub.name === "channel") {
      await put("channel_id", o.channel);
      return reply(`${label} messages will go to <#${o.channel}>.`, "success");
    }
    if (o.message) {
      await put("message", String(o.message).slice(0, 2000));
      return reply(`${label} message saved. Try it with \`/test ${kind}\`.`, "success");
    }
    // Without text, open a box where it can be written over several lines.
    const current = (await greeting(env, guild, kind))?.message ?? "";
    return Response.json({ type: 9, data: { custom_id: `msg:${kind}`, title: `${label} message`, components: [
      row({ type: 4, style: 2, custom_id: "v", label: "Text, {variables} and {embed:name}", max_length: 2000, required: true, ...(current && { value: current }) }),
    ] } });
  }

  // /embed
  if (first.name === "list") {
    const all = await names(env, guild);
    return defer(env, ctx, i, async () => ({ kind: "plain", title: `Embeds (${all.length})`, text: all.map((n) => `\`${n}\``).join("\n") || "No embeds yet. Make one with `/embed create`." }));
  }
  const sub = first.name === "edit" ? first.options![0] : first;
  const o = optionMap(sub.options);
  const embed = String(o.name).trim().toLowerCase();
  if (first.name === "create") {
    if (!/^[a-z0-9_-]{1,32}$/.test(embed)) return reply("Use up to 32 letters, numbers, `-` or `_` for the name, without spaces.");
    if (await load(env, guild, embed)) return reply("There's already an embed with that name.");
    if ((await names(env, guild)).length >= MAX_EMBEDS) return reply(`A server can have ${MAX_EMBEDS} embeds. Delete one first.`);
    await save(env, guild, embed, {});
    return editor(env, i, embed, {}, 4);
  }
  const data = await load(env, guild, embed);
  if (!data) return reply("There is no embed with that name.");
  if (first.name === "delete") {
    await env.DB.prepare("DELETE FROM embeds WHERE guild_id = ? AND name = ?").bind(guild, embed).run();
    return reply(`Deleted the embed \`${embed}\`.`, "success");
  }
  if (first.name === "show") {
    const made = render(data, filler(await api<User>(env, "GET", `/users/${i.member!.user.id}`), await server(env, guild)));
    return made ? Response.json({ type: 4, data: { embeds: [made], components: menuRows([{ name: embed, data }]), allowed_mentions: { parse: [] } } }) : reply("That embed is empty.");
  }
  if (sub.name === "all") return editor(env, i, embed, data, 4);
  if (sub.name === "timestamp") {
    data.timestamp = o.state === "on";
    await save(env, guild, embed, data);
    return editor(env, i, embed, data, 4);
  }
  return form(embed, sub.name as Field, data);
}

/** The form for a welcome or boost message. */
export async function greetingForm(env: Env, i: Interaction): Promise<Response> {
  if (!has(env, i, PERM.MANAGE_GUILD)) return reply("You need the Manage Server permission.");
  const kind = i.data!.custom_id!.split(":")[1] as Greeting;
  const message = i.data!.components![0].components[0].value.slice(0, 2000);
  await env.DB.prepare("INSERT INTO greetings (guild_id, kind, message) VALUES (?, ?, ?) ON CONFLICT (guild_id, kind) DO UPDATE SET message = excluded.message")
    .bind(i.guild_id, kind, message).run();
  return reply(`${kind === "greet" ? "Welcome" : "Boost"} message saved. Try it with \`/test ${kind}\`.`, "success");
}

function send(env: Env, ctx: ExecutionContext, i: Interaction): Response | Promise<Response> {
  const o = optionMap(i.data!.options);
  const guild = i.guild_id!;
  const channel: string = o.channel ?? i.channel_id!;
  return defer(env, ctx, i, async () => {
    if (!o.message && !o.embed) return no("Give me a message, an embed, or both.");
    // A moderator can't use the bot to post somewhere they couldn't post themselves.
    const s = await server(env, guild);
    const mine = await channelPermissions(env, guild, channel, i.member!.user.id, i.member!.roles);
    if (mine === null) return no("I can't find that channel in this server.");
    if (!has(env, i, 0n) && (mine & VIEW_AND_SEND) !== VIEW_AND_SEND) return no("You can't send messages in that channel.");
    const fill = filler(await api<User>(env, "GET", `/users/${i.member!.user.id}`), s);
    const made = await compose(env, guild, `${o.message ?? ""}${o.embed ? ` {embed:${String(o.embed).trim()}}` : ""}`, fill);
    if (made.missing.length) return no(`I couldn't show the embed \`${made.missing[0]}\`. Check the name and that it isn't empty.`);
    const everyone = has(env, i, MENTION_EVERYONE);
    // Mods wait between sends; admins don't. The time is claimed in one step, so two sends at once can't both pass.
    const who = [guild, i.member!.user.id];
    const limited = !has(env, i, 0n), now = Date.now();
    if (limited) {
      const { meta } = await env.DB.prepare("INSERT INTO send_cooldowns (guild_id, user_id, at) VALUES (?, ?, ?) ON CONFLICT (guild_id, user_id) DO UPDATE SET at = excluded.at WHERE at <= excluded.at - ?")
        .bind(...who, now, SEND_COOLDOWN).run();
      if (!meta.changes) {
        const last = await env.DB.prepare("SELECT at FROM send_cooldowns WHERE guild_id = ? AND user_id = ?").bind(...who).first<{ at: number }>();
        return no(`You can use \`/send\` again <t:${Math.ceil(((last?.at ?? now) + SEND_COOLDOWN) / 1000)}:R>.`);
      }
    }
    try {
      const sent = await api<{ id: string }>(env, "POST", `/channels/${channel}/messages`, {
        content: made.content, embeds: made.embeds, components: made.components, allowed_mentions: { parse: everyone ? ["everyone", "roles", "users"] : ["users"] },
      });
      // Remembered so that editing the embed later updates this message too.
      if (made.names.length) {
        const { id, username, avatar } = await api<User>(env, "GET", `/users/${i.member!.user.id}`);
        await env.DB.prepare("INSERT OR REPLACE INTO embed_posts (guild_id, channel_id, message_id, names, template, user) VALUES (?, ?, ?, ?, ?, ?)")
          .bind(guild, channel, sent.id, ` ${made.names.join(" ")} `, `${o.message ?? ""}${o.embed ? ` {embed:${String(o.embed).trim()}}` : ""}`, JSON.stringify({ id, username, avatar })).run();
      }
    } catch (err) {
      // Nothing was sent, so it shouldn't count.
      if (limited) await env.DB.prepare("DELETE FROM send_cooldowns WHERE guild_id = ? AND user_id = ?").bind(...who).run();
      throw err;
    }
    return ok(`Sent to <#${channel}>.`);
  });
}

/** The colour a server chose for boards and lists, if any. */
export async function tint(env: Env, guild: string | undefined, result: Result): Promise<Result> {
  if (result.kind !== "plain" || result.color !== undefined || !guild) return result;
  const found = await env.DB.prepare("SELECT color FROM guild_style WHERE guild_id = ?").bind(guild).first<{ color: number }>().catch(() => null);
  return found ? { ...result, color: found.color } : result;
}
