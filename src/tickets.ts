import { type Env, type Interaction, api, reply, defer, isAdmin, optionMap, PERM } from "./discord.ts";
import { isEnabled } from "./modules.ts";

interface Config {
  category_id: string;
  staff_role_id: string;
  log_channel_id: string;
  oncall_role_id: string | null;
  welcome_message: string | null;
}
interface Ticket { id: number; opener_id: string; claimed_by: string | null }

const config = (env: Env, guildId: string) =>
  env.DB.prepare("SELECT category_id, staff_role_id, log_channel_id, oncall_role_id, welcome_message FROM guild_config WHERE guild_id = ?").bind(guildId).first<Config>();

const openTicketAt = (env: Env, i: Interaction) =>
  env.DB.prepare("SELECT id, opener_id, claimed_by FROM tickets WHERE channel_id = ? AND guild_id = ? AND status = 'open'")
    .bind(i.channel_id, i.guild_id).first<Ticket>();

const isStaff = (i: Interaction, cfg: Config) => isAdmin(i) || i.member!.roles.includes(cfg.staff_role_id);

const DEFAULT_COLOR = 0x5865f2;
const COLORS: Record<string, number> = { blue: 0x5865f2, green: 0x57f287, yellow: 0xfee75c, red: 0xed4245, pink: 0xeb459e, white: 0xffffff, black: 0x010101, purple: 0x9b59b6, orange: 0xe67e22 };
const BUTTON_STYLES: Record<string, number> = { blue: 1, grey: 2, green: 3, red: 4 };

export function parseColor(input?: string): number | null {
  if (!input) return DEFAULT_COLOR;
  const value = input.trim().toLowerCase();
  if (value in COLORS) return COLORS[value];
  const hex = value.replace(/^#/, "");
  return /^[0-9a-f]{6}$/.test(hex) ? parseInt(hex, 16) : null;
}

// Slash command options are single-line, so people type \n for a new line.
const lines = (text: string) => text.replaceAll("\\n", "\n");

// Permissions that staff must never be able to hand themselves through /oncall:
// kick, ban, admin, manage channels/server/messages, mention everyone, manage nicknames/roles/webhooks, time out.
const DANGEROUS = [1n, 2n, 3n, 4n, 5n, 13n, 17n, 27n, 28n, 29n, 40n].reduce((all, bit) => all | (1n << bit), 0n);

export async function setupCommand(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  if (!isAdmin(i)) return reply("You need the Manage Server permission.");
  const opt = optionMap(i.data!.options![0].options);
  const guild = i.guild_id!;

  return defer(env, ctx, i, async () => {
    const old = await config(env, guild);
    const roles = await api<{ id: string; permissions: string; managed: boolean; mentionable: boolean }[]>(env, "GET", `/guilds/${guild}/roles`);
    const wanted = opt.oncall_role ?? old?.oncall_role_id;
    let oncall = roles.find((r) => r.id === wanted);
    if (oncall && (oncall.id === guild || oncall.managed || (BigInt(oncall.permissions) & DANGEROUS) !== 0n)) {
      return "Pick a different on-call role. It can't be @everyone, a bot's role, or a role with moderation or admin permissions, because staff give it to themselves.";
    }
    oncall ??= await api(env, "POST", `/guilds/${guild}/roles`, { name: "On Call", permissions: "0", mentionable: true });

    const welcome = opt.welcome_message ? lines(opt.welcome_message) : old?.welcome_message ?? null;
    await env.DB.prepare(
      "INSERT INTO guild_config (guild_id, category_id, staff_role_id, log_channel_id, oncall_role_id, welcome_message) VALUES (?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT (guild_id) DO UPDATE SET category_id = excluded.category_id, staff_role_id = excluded.staff_role_id, " +
      "log_channel_id = excluded.log_channel_id, oncall_role_id = excluded.oncall_role_id, welcome_message = excluded.welcome_message",
    ).bind(guild, opt.category, opt.staff_role, opt.log_channel, oncall!.id, welcome).run();

    const warning = oncall!.mentionable ? "" : "\nThat on-call role isn't mentionable, so turn on \"Allow anyone to @mention this role\" or pings won't notify.";
    return `Saved. On-call role: <@&${oncall!.id}>. Staff can use /oncall on. Now run /panel.${warning}`;
  });
}

export async function panelCommand(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  if (!isAdmin(i)) return reply("You need the Manage Server permission.");
  if (!(await isEnabled(env, i.guild_id!, "tickets"))) return reply("The tickets module is off.");
  if (!(await config(env, i.guild_id!))) return reply("Run /setup tickets first.");

  const opt = optionMap(i.data!.options);
  const color = parseColor(opt.color);
  if (color === null) return reply("Use a color like #ff8800, or a name such as red, green or purple.");
  for (const key of ["image", "thumbnail"]) {
    if (opt[key] && !/^https:\/\/\S+$/.test(opt[key])) return reply(`The ${key} must be an https:// link.`);
  }

  const embed = {
    title: opt.title ?? "Support",
    description: lines(opt.description ?? "Press the button to open a private ticket."),
    color,
    ...(opt.footer && { footer: { text: opt.footer } }),
    ...(opt.image && { image: { url: opt.image } }),
    ...(opt.thumbnail && { thumbnail: { url: opt.thumbnail } }),
  };
  const button = { type: 2, style: BUTTON_STYLES[opt.button_color ?? "blue"], label: opt.button_label ?? "Open ticket", custom_id: "ticket:open" };

  return defer(env, ctx, i, async () => {
    const channel = opt.channel ?? i.channel_id;
    await api(env, "POST", `/channels/${channel}/messages`, { embeds: [embed], components: [{ type: 1, components: [button] }] });
    return `Panel posted in <#${channel}>.`;
  });
}

export async function openTicket(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  const guild = i.guild_id!;
  const user = i.member!.user;
  if (!(await isEnabled(env, guild, "tickets"))) return reply("Tickets are turned off.");
  const cfg = await config(env, guild);
  if (!cfg) return reply("Tickets are not set up yet.");

  return defer(env, ctx, i, async () => {
    // The unique index makes a double click unable to create two tickets.
    const row = await env.DB.prepare("INSERT INTO tickets (guild_id, opener_id) VALUES (?, ?) ON CONFLICT DO NOTHING RETURNING id")
      .bind(guild, user.id).first<{ id: number }>();
    if (!row) {
      const old = await env.DB.prepare("SELECT id, channel_id FROM tickets WHERE guild_id = ? AND opener_id = ? AND status = 'open'")
        .bind(guild, user.id).first<{ id: number; channel_id: string | null }>();
      if (!old?.channel_id) return "Your ticket is still being created. Try again in a moment.";
      try {
        await api(env, "GET", `/channels/${old.channel_id}`);
        return `You already have a ticket: <#${old.channel_id}>`;
      } catch (err) {
        if (!String(err).includes(": 404 ")) throw err;
        await env.DB.prepare("UPDATE tickets SET status = 'closed' WHERE id = ?").bind(old.id).run();
        return "Your old ticket channel was deleted. Press the button again.";
      }
    }

    const allow = String(PERM.VIEW | PERM.SEND | PERM.EMBED | PERM.ATTACH | PERM.HISTORY);
    let channel: { id: string };
    try {
      channel = await api(env, "POST", `/guilds/${guild}/channels`, {
        name: `ticket-${row.id}`,
        type: 0,
        parent_id: cfg.category_id,
        permission_overwrites: [
          { id: guild, type: 0, deny: String(PERM.VIEW) },
          { id: user.id, type: 1, allow },
          { id: cfg.staff_role_id, type: 0, allow },
          { id: env.DISCORD_APPLICATION_ID, type: 1, allow },
          ...(cfg.oncall_role_id ? [{ id: cfg.oncall_role_id, type: 0, allow }] : []),
        ],
      });
    } catch (err) {
      await env.DB.prepare("DELETE FROM tickets WHERE id = ?").bind(row.id).run();
      throw err;
    }
    await env.DB.prepare("UPDATE tickets SET channel_id = ? WHERE id = ?").bind(channel.id, row.id).run();
    const ping = cfg.oncall_role_id ?? cfg.staff_role_id;
    await api(env, "POST", `/channels/${channel.id}/messages`, {
      content: `<@${user.id}> <@&${ping}>`,
      allowed_mentions: { users: [user.id], roles: [ping] },
      embeds: [{ description: cfg.welcome_message ?? "Describe your problem and staff will reply.", color: DEFAULT_COLOR }],
      components: [{ type: 1, components: [
        { type: 2, style: 2, label: "Claim", custom_id: "ticket:claim" },
        { type: 2, style: 4, label: "Close", custom_id: "ticket:close" },
      ] }],
    });
    return `Ticket opened: <#${channel.id}>`;
  });
}

export async function claimTicket(env: Env, i: Interaction): Promise<Response> {
  const [cfg, ticket] = await Promise.all([config(env, i.guild_id!), openTicketAt(env, i)]);
  if (!cfg || !ticket) return reply("This isn't an open ticket.");
  if (!isStaff(i, cfg)) return reply("Only staff can claim tickets.");
  const res = await env.DB.prepare("UPDATE tickets SET claimed_by = ? WHERE id = ? AND claimed_by IS NULL").bind(i.member!.user.id, ticket.id).run();
  if (!res.meta.changes) return reply("Someone already claimed this ticket.");
  return Response.json({ type: 4, data: { content: `<@${i.member!.user.id}> claimed this ticket.`, allowed_mentions: { parse: [] } } });
}

async function transcript(env: Env, channelId: string): Promise<string> {
  const all: any[] = [];
  let before = "";
  for (let page = 0; page < 20; page++) {
    const batch = await api<any[]>(env, "GET", `/channels/${channelId}/messages?limit=100${before && `&before=${before}`}`);
    all.push(...batch);
    if (batch.length < 100) break;
    before = batch[batch.length - 1].id;
  }
  return all.reverse().map((m) => {
    const files = (m.attachments ?? []).map((a: any) => a.url).join(" ");
    return `[${m.timestamp}] ${m.author.username}: ${m.content} ${files}`.trimEnd();
  }).join("\n");
}

export async function closeTicket(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  const [cfg, ticket] = await Promise.all([config(env, i.guild_id!), openTicketAt(env, i)]);
  if (!cfg || !ticket) return reply("This isn't an open ticket.");
  if (!isStaff(i, cfg) && i.member!.user.id !== ticket.opener_id) return reply("Only the opener or staff can close this.");

  return defer(env, ctx, i, async () => {
    // Save the transcript before deleting anything, so a failure here loses no messages.
    const form = new FormData();
    form.append("payload_json", JSON.stringify({
      content: `Ticket ${ticket.id} opened by <@${ticket.opener_id}>, closed by <@${i.member!.user.id}>`,
      allowed_mentions: { parse: [] },
    }));
    form.append("files[0]", new Blob([await transcript(env, i.channel_id!)], { type: "text/plain" }), `ticket-${ticket.id}.txt`);
    await api(env, "POST", `/channels/${cfg.log_channel_id}/messages`, form);
    await api(env, "DELETE", `/channels/${i.channel_id}`);
    await env.DB.prepare("UPDATE tickets SET status = 'closed' WHERE id = ?").bind(ticket.id).run();
    return "Ticket closed.";
  });
}

export async function oncallCommand(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  if (!(await isEnabled(env, i.guild_id!, "tickets"))) return reply("The tickets module is off.");
  const cfg = await config(env, i.guild_id!);
  if (!cfg?.oncall_role_id) return reply("An admin needs to run /setup tickets first.");
  if (!isStaff(i, cfg)) return reply("Only staff can use this.");
  const action = i.data!.options![0].name;
  const role = cfg.oncall_role_id;
  if (action === "status") return reply(i.member!.roles.includes(role) ? "You are on call." : "You are not on call.");
  return defer(env, ctx, i, async () => {
    await api(env, action === "on" ? "PUT" : "DELETE", `/guilds/${i.guild_id}/members/${i.member!.user.id}/roles/${role}`);
    return action === "on" ? "You are now on call." : "You are no longer on call.";
  });
}

export async function memberCommand(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  const [cfg, ticket] = await Promise.all([config(env, i.guild_id!), openTicketAt(env, i)]);
  if (!cfg || !ticket) return reply("Use this inside an open ticket.");
  if (!isStaff(i, cfg)) return reply("Only staff can add or remove people.");
  const user = optionMap(i.data!.options).user;
  const adding = i.data!.name === "add";
  if (user === env.DISCORD_APPLICATION_ID) return reply("I need to stay in the ticket.");
  if (!adding && user === ticket.opener_id) return reply("You can't remove the person who opened the ticket. Close it instead.");

  return defer(env, ctx, i, async () => {
    const path = `/channels/${i.channel_id}/permissions/${user}`;
    if (adding) await api(env, "PUT", path, { type: 1, allow: String(PERM.VIEW | PERM.SEND | PERM.EMBED | PERM.ATTACH | PERM.HISTORY) });
    else await api(env, "DELETE", path);
    return adding ? `Added <@${user}> to this ticket.` : `Removed <@${user}>. If they have a staff or admin role, they can still see it.`;
  });
}

export async function unclaimTicket(env: Env, i: Interaction): Promise<Response> {
  const [cfg, ticket] = await Promise.all([config(env, i.guild_id!), openTicketAt(env, i)]);
  if (!cfg || !ticket) return reply("This isn't an open ticket.");
  if (!ticket.claimed_by) return reply("Nobody has claimed this ticket.");
  if (!isStaff(i, cfg) || (ticket.claimed_by !== i.member!.user.id && !isAdmin(i))) return reply("Only the person who claimed it or an admin can unclaim it.");
  await env.DB.prepare("UPDATE tickets SET claimed_by = NULL WHERE id = ?").bind(ticket.id).run();
  return reply("Ticket unclaimed.");
}

export async function renameTicket(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  const [cfg, ticket] = await Promise.all([config(env, i.guild_id!), openTicketAt(env, i)]);
  if (!cfg || !ticket) return reply("Use this inside an open ticket.");
  if (!isStaff(i, cfg)) return reply("Only staff can rename tickets.");
  const name = optionMap(i.data!.options).name;
  return defer(env, ctx, i, async () => {
    try {
      await api(env, "PATCH", `/channels/${i.channel_id}`, { name });
    } catch (err) {
      if (String(err).includes(": 429 ")) return "Discord only allows two renames per channel every 10 minutes. Try again later.";
      throw err;
    }
    return "Ticket renamed.";
  });
}
