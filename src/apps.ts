/**
 * Applications. /application sets them up (custom IDs ae:), members apply from a dropdown on an embed (ap:),
 * and staff accept or deny in a review channel (ar:).
 */
import { type Env, type Interaction, api, defer, reply, has, ok, no, note, send, embeds, optionMap, PERM, DANGEROUS } from "./discord.ts";
import { channelPermissions } from "./access.ts";
import { gateway } from "./leveling.ts";
import { load, save, refreshPosts } from "./messages.ts";
import { choose } from "./rolemenu.ts";

export interface Application {
  open: boolean; questions: string[]; cooldown: number; minLevel: number; minDays: number;
  channel?: string; reviewer?: string; role?: string; accept?: string; deny?: string;
}
interface Submission { id: string; guild_id: string; name: string; user_id: string; status: string; message_id: string | null }

const MAX_APPS = 10, MAX_QUESTIONS = 20, PER_PAGE = 5, DAY = 86400;
const NAME = /^[\w-]{1,32}$/;
const now = () => Math.floor(Date.now() / 1000);
const fresh = (): Application => ({ open: true, questions: [], cooldown: 7, minLevel: 0, minDays: 0 });

async function find(env: Env, guild: string, name: string): Promise<Application | null> {
  const row = await env.DB.prepare("SELECT data FROM apps WHERE guild_id = ? AND name = ?").bind(guild, name).first<{ data: string }>();
  return row ? JSON.parse(row.data) : null;
}
const store = (env: Env, guild: string, name: string, app: Application) =>
  env.DB.prepare("INSERT OR REPLACE INTO apps (guild_id, name, data) VALUES (?, ?, ?)").bind(guild, name, JSON.stringify(app)).run();
const names = async (env: Env, guild: string) =>
  (await env.DB.prepare("SELECT name FROM apps WHERE guild_id = ? ORDER BY name").bind(guild).all<{ name: string }>()).results.map((r) => r.name);
/** How many applications one person may have waiting, across all of them. */
const maxPending = async (env: Env, guild: string) =>
  (await env.DB.prepare("SELECT max_pending FROM app_config WHERE guild_id = ?").bind(guild).first<{ max_pending: number }>())?.max_pending ?? 1;

const row = (...components: object[]) => ({ type: 1, components });
const button = (style: number, label: string, custom_id: string) => ({ type: 2, style, label, custom_id });
/** An answer only the person who pressed can see. */
const quiet = (result: Parameters<typeof embeds>[0], components: object[] = [], type: 4 | 7 = 4) =>
  Response.json({ type, data: { embeds: embeds(result), components, flags: 64, allowed_mentions: { parse: [] } } });

// --- setting up

/** What still has to be filled in before anyone can apply. */
const unfinished = (app: Application) => [!app.questions.length && "questions", !app.channel && "a review channel"].filter(Boolean).join(" and ");

async function editor(env: Env, guild: string, name: string, app: Application, type: 4 | 7, warning = ""): Promise<Response> {
  const or = (value: string | undefined, as: (v: string) => string, none: string) => (value ? as(value) : none);
  const missing = unfinished(app);
  const text = [
    `## Application \`${name}\``,
    `**Status:** ${app.open ? "open" : "closed"}${missing ? ` (still needs ${missing})` : ""}`,
    `**Review channel:** ${or(app.channel, (c) => `<#${c}>`, "not set")}`,
    `**Reviewers:** ${or(app.reviewer, (r) => `<@&${r}> and Manage Server`, "Manage Server only")}`,
    `**Role when accepted:** ${or(app.role, (r) => `<@&${r}>`, "none")}`,
    `**Wait after a denial:** ${app.cooldown} day(s)`,
    `**Pending per person (whole server):** ${await maxPending(env, guild)}`,
    `**Needed to apply:** level ${app.minLevel}, ${app.minDays} day(s) in the server`,
    `**Questions (${app.questions.length}):**`,
    app.questions.map((q, n) => `${n + 1}. ${q}`).join("\n") || "None yet.",
  ].join("\n");
  const picker = (kind: number, action: string, placeholder: string, value: string | undefined, of: string, extra: object = {}) =>
    row({ type: kind, custom_id: `ae:${action}:${name}`, placeholder, min_values: 0, max_values: 1, ...extra, ...(value && { default_values: [{ id: value, type: of }] }) });
  return Response.json({ type, data: {
    flags: 64, allowed_mentions: { parse: [] },
    content: warning ? `${text.slice(0, 1700)}\n\n${warning}` : text.slice(0, 2000),
    components: [
      picker(8, "channel", "Review channel", app.channel, "channel", { channel_types: [0, 5] }),
      picker(6, "reviewer", "Reviewer role (optional)", app.reviewer, "role"),
      picker(6, "role", "Role given when accepted (optional)", app.role, "role"),
      row(button(1, "Questions", `ae:questions:${name}`), button(2, "Limits", `ae:limits:${name}`), button(2, "DM messages", `ae:messages:${name}`),
        button(app.open ? 4 : 3, app.open ? "Close" : "Open", `ae:toggle:${name}`)),
    ],
  } });
}

const input = (custom_id: string, label: string, value: string, max: number, long = false, placeholder = "") =>
  row({ type: 4, style: long ? 2 : 1, custom_id, label, max_length: max, required: false, ...(value && { value }), ...(placeholder && { placeholder }) });
const modal = (custom_id: string, title: string, components: object[]) => Response.json({ type: 9, data: { custom_id, title, components } });
const typedValues = (i: Interaction): Record<string, string> => Object.fromEntries((i.data!.components ?? [])
  .flatMap((c: any) => (c.component ? [c.component] : c.components)).map((c: any) => [c.custom_id, String(c.value ?? "").trim()]));

/** Drops roles that have since been deleted, because Discord refuses a picker that names one. */
async function prune(env: Env, guild: string, app: Application): Promise<void> {
  if (!app.role && !app.reviewer) return;
  const there = new Set((await api<{ roles: { id: string }[] }>(env, "GET", `/guilds/${guild}`)).roles.map((r) => r.id));
  if (app.role && !there.has(app.role)) delete app.role;
  if (app.reviewer && !there.has(app.reviewer)) delete app.reviewer;
}

export async function applicationCommand(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  if (!has(env, i, PERM.MANAGE_GUILD)) return reply("You need the Manage Server permission.");
  const guild = i.guild_id!;
  const sub = i.data!.options![0];
  const name = String(optionMap(sub.options).name ?? "").trim().toLowerCase();
  if (sub.name === "list") {
    const all = await names(env, guild);
    const lines = await Promise.all(all.map(async (n) => {
      const app = (await find(env, guild, n))!;
      return `**${n}**: ${app.open ? "open" : "closed"}, ${app.questions.length} question(s)`;
    }));
    return reply(lines.join("\n") || "No applications yet. Make one with `/application create`.", "plain");
  }
  if (!NAME.test(name)) return reply("Names can use letters, numbers, `-` and `_`, up to 32 characters.");
  let app = await find(env, guild, name);
  if (sub.name === "create") {
    if (app) return reply(`\`${name}\` already exists. Use \`/application edit\`.`);
    if ((await names(env, guild)).length >= MAX_APPS) return reply(`A server can have ${MAX_APPS} applications.`);
    app = fresh();
    await store(env, guild, name, app);
  }
  if (!app) return reply(`There is no application called \`${name}\`.`);
  if (sub.name === "create" || sub.name === "edit") {
    await prune(env, guild, app);
    return editor(env, guild, name, app, 4);
  }
  if (sub.name === "delete") {
    await env.DB.prepare("DELETE FROM apps WHERE guild_id = ? AND name = ?").bind(guild, name).run();
    await env.DB.prepare("DELETE FROM submissions WHERE guild_id = ? AND name = ?").bind(guild, name).run();
    await env.DB.prepare("DELETE FROM app_drafts WHERE guild_id = ? AND name = ?").bind(guild, name).run();
    return reply(`Deleted \`${name}\` and its records.`, "success");
  }
  app.open = sub.name === "open";
  await store(env, guild, name, app);
  const missing = app.open ? unfinished(app) : "";
  return reply(missing ? `\`${name}\` is open, but it still needs ${missing}.` : `\`${name}\` is now ${app.open ? "open" : "closed"}.`, "success");
}

export async function applicationAutocomplete(env: Env, i: Interaction): Promise<Response> {
  const sub = i.data!.options![0] as any;
  const typed = String(sub.options?.find((o: any) => o.focused)?.value ?? "").toLowerCase();
  const all = has(env, i, PERM.MANAGE_GUILD) ? await names(env, i.guild_id!) : [];
  return Response.json({ type: 8, data: { choices: all.filter((n) => n.includes(typed)).slice(0, 25).map((n) => ({ name: n, value: n })) } });
}

/** The /embed editor's "Application menu" button, and the list it opens. */
export async function applicationMenu(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  if (!has(env, i, PERM.MANAGE_GUILD)) return reply("You need the Manage Server permission to add applications to an embed.");
  const [prefix, , embed] = i.data!.custom_id!.split(":");
  const guild = i.guild_id!;
  const data = await load(env, guild, embed);
  if (!data) return reply("That embed no longer exists.");
  const all = await names(env, guild);
  if (!all.length) return reply("Make an application first with `/application create`.");
  if (prefix === "ae") {
    data.apps = (i.data!.values ?? []).filter((n) => all.includes(n));
    await save(env, guild, embed, data);
    ctx.waitUntil(refreshPosts(env, guild, embed));
  }
  const chosen = (data.apps ?? []).filter((n) => all.includes(n));
  return Response.json({ type: prefix === "ae" ? 7 : 4, data: {
    flags: 64,
    content: chosen.length ? `\`${embed}\` offers: ${chosen.join(", ")}. Send it with \`/send\`.` : `Which applications should \`${embed}\` offer?`,
    components: [row({ type: 3, custom_id: `ae:embed:${embed}`, placeholder: "Applications in the dropdown", min_values: 0, max_values: all.length,
      options: all.map((n) => ({ label: n, value: n, default: chosen.includes(n) })) })],
  } });
}

/** Everything else the application editor does. */
export async function applicationEdit(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  const [, action, name] = i.data!.custom_id!.split(":");
  if (action === "embed") return applicationMenu(env, ctx, i);
  if (!has(env, i, PERM.MANAGE_GUILD)) return reply("You need the Manage Server permission.");
  const guild = i.guild_id!;
  const app = await find(env, guild, name);
  if (!app) return reply("That application no longer exists.");

  if (action === "questions") {
    return modal(`ae:q:${name}`, "Questions", [input("questions", "One question per line (up to 20)", app.questions.join("\n"), 2100, true, "Why do you want to join?\nHow old is your account? [short]")]);
  }
  if (action === "limits") {
    return modal(`ae:l:${name}`, "Limits", [
      input("cooldown", "Days to wait after a denial (0 = none)", String(app.cooldown), 3),
      input("pending", "Pending per person, whole server", String(await maxPending(env, guild)), 2),
      input("level", "Level needed to apply (0 = none)", String(app.minLevel), 3),
      input("days", "Days in the server needed (0 = none)", String(app.minDays), 4),
    ]);
  }
  if (action === "messages") {
    return modal(`ae:m:${name}`, "DM messages", [
      input("accept", "Sent when accepted (empty: default)", app.accept ?? "", 1000, true),
      input("deny", "Sent when denied (empty: default)", app.deny ?? "", 1000, true),
    ]);
  }

  let warning = "";
  const picked = i.data!.values?.[0];
  const typed = typedValues(i);
  if (action === "toggle") app.open = !app.open;
  else if (action === "channel") {
    const me = picked ? await api<{ roles: string[] }>(env, "GET", `/guilds/${guild}/members/${env.DISCORD_APPLICATION_ID}`) : null;
    const can = picked ? await channelPermissions(env, guild, picked, env.DISCORD_APPLICATION_ID, me!.roles) : null;
    const needed = (1n << 10n) | PERM.SEND | (1n << 14n);
    if (picked && (can === null || (!(can & (1n << 3n)) && (can & needed) !== needed))) warning = `I need View Channel, Send Messages and Embed Links in <#${picked}> first.`;
    else app.channel = picked;
  } else if (action === "reviewer") app.reviewer = picked;
  else if (action === "role") {
    if (!has(env, i, PERM.MANAGE_ROLES)) warning = "You need Manage Roles to choose the role that gets given.";
    else if (!picked) delete app.role;
    else {
      const { roles, refused } = await choose(env, i, { roles: [] }, [picked]);
      if (roles.length) app.role = picked;
      else warning = `I can't use that role. ${refused.join("")}`;
    }
  } else if (action === "q") {
    const lines = (typed.questions ?? "").split("\n").map((q) => q.trim()).filter(Boolean);
    app.questions = lines.slice(0, MAX_QUESTIONS).map((q) => q.slice(0, 100));
    if (lines.length > MAX_QUESTIONS || lines.some((q) => q.length > 100)) warning = "I kept 20 questions at most, each up to 100 characters.";
  } else if (action === "l") {
    const number = (text: string | undefined, fallback: number, min: number, max: number) =>
      /^\d+$/.test(text ?? "") ? Math.min(Math.max(Number(text), min), max) : fallback;
    app.cooldown = number(typed.cooldown, app.cooldown, 0, 365);
    app.minLevel = number(typed.level, app.minLevel, 0, 200);
    app.minDays = number(typed.days, app.minDays, 0, 3650);
    await env.DB.prepare("INSERT OR REPLACE INTO app_config (guild_id, max_pending) VALUES (?, ?)")
      .bind(guild, number(typed.pending, await maxPending(env, guild), 1, MAX_APPS)).run();
  } else if (action === "m") {
    app.accept = typed.accept || undefined;
    app.deny = typed.deny || undefined;
  }
  await store(env, guild, name, app);
  return editor(env, guild, name, app, 7, warning);
}

// --- applying

/** Why this member can't apply right now, or null if they can. */
async function cannot(env: Env, i: Interaction, name: string, app: Application | null): Promise<string | null> {
  if (!app) return "That application no longer exists.";
  if (!app.open) return "That application is closed right now.";
  if (unfinished(app)) return "That application isn't set up yet.";
  const guild = i.guild_id!, user = i.member!.user.id;
  if (await gateway(env).isBlocked(guild, "applications", { user, roles: i.member!.roles, channel: i.channel_id })) return "You're not allowed to apply here.";
  const pending = (await env.DB.prepare("SELECT name FROM submissions WHERE guild_id = ? AND user_id = ? AND status = 'pending'").bind(guild, user).all<{ name: string }>()).results;
  if (pending.some((p) => p.name === name)) return "You've already applied. Wait for staff to answer.";
  const limit = await maxPending(env, guild);
  if (pending.length >= limit) return `You can only have ${limit} application(s) waiting at a time.`;
  const denied = await env.DB.prepare("SELECT MAX(decided_at) AS at FROM submissions WHERE guild_id = ? AND user_id = ? AND name = ? AND status = 'denied'")
    .bind(guild, user, name).first<{ at: number | null }>();
  const again = (denied?.at ?? 0) + app.cooldown * DAY;
  if (denied?.at && again > now()) return `You can apply again <t:${again}:R>.`;
  const joined = Date.parse(i.member!.joined_at ?? "");
  if (app.minDays && !(Date.now() - joined >= app.minDays * DAY * 1000)) return `You need to be in the server for ${app.minDays} day(s) first.`;
  if (app.minLevel && (await gateway(env).rank(guild, user)).level < app.minLevel) return `You need to be level ${app.minLevel} first.`;
  return null;
}

function page(name: string, app: Application, number: number): Response {
  const questions = app.questions.slice(number * PER_PAGE, (number + 1) * PER_PAGE);
  return modal(`ap:page:${name}:${number}`, `Application: ${name}`, questions.map((question, n) => {
    const short = /\s*\[short\]$/i.test(question);
    const text = question.replace(/\s*\[short\]$/i, "") || "Your answer";
    const long = text.length > 45; // a heading holds 45 characters, so longer questions go underneath
    return { type: 18, label: long ? `Question ${number * PER_PAGE + n + 1}` : text, ...(long && { description: text }),
      component: { type: 4, style: short ? 1 : 2, custom_id: `a${n}`, max_length: short ? 200 : 1000, required: true } };
  }));
}

/** Splits the answers over as many messages as Discord's limits need. */
function review(name: string, user: string, id: string, answers: [string, string][]) {
  const messages: { title?: string; color: number; description: string }[] = [];
  let text = `<@${user}> (\`${user}\`) applied for **${name}**.`;
  for (const [question, answer] of answers) {
    const block = `\n\n**${question.replace(/\s*\[short\]$/i, "")}**\n${answer}`;
    if (text.length + block.length > 4000) (messages.push({ color: 0x5865f2, description: text }), (text = ""));
    text += block;
  }
  messages.push({ color: 0x5865f2, description: text });
  return messages.map((embed, n) => ({
    embeds: [n ? embed : { ...embed, title: "New application" }], allowed_mentions: { parse: [] },
    ...(n === messages.length - 1 && { components: [row(button(3, "Accept", `ar:accept:${id}`), button(4, "Deny", `ar:deny:${id}`), button(2, "Deny with reason", `ar:why:${id}`))] }),
  }));
}

/** The dropdown (ap:menu), the Continue button (ap:next) and the filled-in forms (ap:page). */
export async function apply(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  const [, action, rawName, rawNumber] = i.data!.custom_id!.split(":");
  const guild = i.guild_id!, user = i.member!.user.id;
  const name = action === "menu" ? String(i.data!.values?.[0]) : rawName;
  const app = await find(env, guild, name);
  const number = Number(rawNumber ?? 0);

  if (action !== "page") {
    // Redrawing the public menu clears the choice, so it can be picked again if the form is closed.
    const message = i.message as { id: string; components?: unknown[] } | undefined;
    if (action === "menu" && message?.components) {
      ctx.waitUntil(new Promise((r) => setTimeout(r, 800))
        .then(() => api(env, "PATCH", `/channels/${i.channel_id}/messages/${message.id}`, { components: message.components }))
        .catch((err) => console.error(err)));
    }
    const why = await cannot(env, i, name, app);
    return why ? quiet(no(why)) : page(name, app!, action === "menu" ? 0 : number);
  }

  const why = await cannot(env, i, name, app);
  const type = number ? 7 : 4; // later pages replace the "Continue" message
  if (why) return quiet(no(why), [], type);
  const draft = number ? await env.DB.prepare("SELECT answers FROM app_drafts WHERE guild_id = ? AND user_id = ? AND name = ?").bind(guild, user, name).first<{ answers: string }>() : null;
  const answers: [string, string][] = draft ? JSON.parse(draft.answers) : [];
  if (number && answers.length !== number * PER_PAGE) return quiet(no("Please start that application again."), [], type);
  const typed = typedValues(i);
  app!.questions.slice(number * PER_PAGE, (number + 1) * PER_PAGE).forEach((q, n) => answers.push([q, typed[`a${n}`] ?? ""]));

  if (answers.length < app!.questions.length) {
    await env.DB.prepare("INSERT OR REPLACE INTO app_drafts (guild_id, user_id, name, answers) VALUES (?, ?, ?, ?)").bind(guild, user, name, JSON.stringify(answers)).run();
    const pages = Math.ceil(app!.questions.length / PER_PAGE);
    return quiet(note(`Part ${number + 1} of ${pages} saved. Press Continue for the next one.`),
      [row(button(1, "Continue", `ap:next:${name}:${number + 1}`))], type);
  }

  const id = [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, "0")).join("");
  await env.DB.prepare("INSERT INTO submissions (id, guild_id, name, user_id, answers, status, created_at) VALUES (?, ?, ?, ?, ?, 'pending', ?)")
    .bind(id, guild, name, user, JSON.stringify(answers), now()).run();
  try {
    for (const message of review(name, user, id, answers)) await api(env, "POST", `/channels/${app!.channel}/messages`, message);
  } catch (err) {
    console.error(err);
    await env.DB.prepare("DELETE FROM submissions WHERE id = ?").bind(id).run();
    return quiet(no("I couldn't send it to staff. Please tell them, then try again."), [], type);
  }
  await env.DB.prepare("DELETE FROM app_drafts WHERE guild_id = ? AND user_id = ? AND name = ?").bind(guild, user, name).run();
  return quiet(ok(`Your **${name}** application is in. You'll get a DM with the answer, if your DMs are open.`), [], type);
}

// --- deciding

export async function decide(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  const [, action, id] = i.data!.custom_id!.split(":");
  const guild = i.guild_id!, staff = i.member!.user.id;
  const found = await env.DB.prepare("SELECT * FROM submissions WHERE id = ? AND guild_id = ?").bind(id, guild).first<Submission>();
  if (!found) return quiet(no("That application was deleted."));
  const app = (await find(env, guild, found.name)) ?? fresh();
  if (!has(env, i, PERM.MANAGE_GUILD) && !(app.reviewer && i.member!.roles.includes(app.reviewer))) return quiet(no("You're not a reviewer for this application."));
  if (found.user_id === staff && !has(env, i, 0n)) return quiet(no("You can't decide your own application."));
  if (action === "why") return modal(`ar:reason:${id}`, "Deny with reason", [input("reason", "Reason, sent to the applicant", "", 500, true)]);

  const accepted = action === "accept";
  const reason = action === "reason" ? typedValues(i).reason : "";
  // One step, so two reviewers pressing at once can't both decide.
  const { meta } = await env.DB.prepare("UPDATE submissions SET status = ?, decided_at = ?, decided_by = ?, reason = ? WHERE id = ? AND status = 'pending'")
    .bind(accepted ? "accepted" : "denied", now(), staff, reason || null, id).run();
  if (!meta.changes) return quiet(no("Someone already decided this one."));

  ctx.waitUntil((async () => {
    const problems: string[] = [];
    if (accepted && app.role) {
      try {
        const { roles } = await api<{ roles: { id: string; permissions: string }[] }>(env, "GET", `/guilds/${guild}`);
        const role = roles.find((r) => r.id === app.role);
        if (!role || (BigInt(role.permissions) & DANGEROUS) !== 0n) throw new Error("unsafe role");
        await api(env, "PUT", `/guilds/${guild}/members/${found.user_id}/roles/${app.role}`, undefined, "Application accepted");
      } catch (err) {
        console.error(err);
        problems.push("I couldn't give the role. Check they're still here and my role is above it.");
      }
    }
    try {
      const server = await api<{ name: string }>(env, "GET", `/guilds/${guild}`);
      const channel = await api<{ id: string }>(env, "POST", "/users/@me/channels", { recipient_id: found.user_id });
      const custom = accepted ? app.accept : app.deny;
      await send(env, "POST", `/channels/${channel.id}/messages`, note(
        (custom || `Your **${found.name}** application in **${server.name}** was ${accepted ? "accepted. Welcome!" : "denied."}`) + (reason ? `\n**Reason:** ${reason}` : "")));
    } catch (err) {
      console.error(err);
      problems.push("I couldn't DM them.");
    }
    if (problems.length) {
      await new Promise((r) => setTimeout(r, 800));
      await api(env, "POST", `/webhooks/${env.DISCORD_APPLICATION_ID}/${i.token}`, { embeds: embeds(no(problems.join("\n"))), flags: 64 }).catch((err) => console.error(err));
    }
  })());
  return Response.json({ type: 7, data: {
    content: `${accepted ? "✅ Accepted" : "❌ Denied"} by <@${staff}> <t:${now()}:R>${reason ? `\n**Reason:** ${reason}` : ""}`,
    components: [], allowed_mentions: { parse: [] },
  } });
}
