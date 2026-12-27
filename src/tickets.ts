import { type Env, type Interaction, api, reply, defer, isAdmin, PERM } from "./discord.ts";
import { isEnabled } from "./modules.ts";

interface Config { category_id: string; staff_role_id: string; log_channel_id: string }
interface Ticket { id: number; opener_id: string; claimed_by: string | null }

const config = (env: Env, guildId: string) =>
  env.DB.prepare("SELECT category_id, staff_role_id, log_channel_id FROM guild_config WHERE guild_id = ?").bind(guildId).first<Config>();

const openTicketAt = (env: Env, i: Interaction) =>
  env.DB.prepare("SELECT id, opener_id, claimed_by FROM tickets WHERE channel_id = ? AND guild_id = ? AND status = 'open'")
    .bind(i.channel_id, i.guild_id).first<Ticket>();

const isStaff = (i: Interaction, cfg: Config) => isAdmin(i) || i.member!.roles.includes(cfg.staff_role_id);

export async function setupCommand(env: Env, i: Interaction): Promise<Response> {
  if (!isAdmin(i)) return reply("You need the Manage Server permission.");
  const opt = Object.fromEntries(i.data!.options![0].options!.map((o) => [o.name, o.value!]));
  await env.DB.prepare(
    "INSERT INTO guild_config (guild_id, category_id, staff_role_id, log_channel_id) VALUES (?, ?, ?, ?) " +
    "ON CONFLICT (guild_id) DO UPDATE SET category_id = excluded.category_id, staff_role_id = excluded.staff_role_id, log_channel_id = excluded.log_channel_id",
  ).bind(i.guild_id, opt.category, opt.staff_role, opt.log_channel).run();
  return reply("Ticket settings saved. Now run /panel in the channel where people should open tickets.");
}

export async function panelCommand(env: Env, ctx: ExecutionContext, i: Interaction): Promise<Response> {
  if (!isAdmin(i)) return reply("You need the Manage Server permission.");
  if (!(await isEnabled(env, i.guild_id!, "tickets"))) return reply("The tickets module is off.");
  if (!(await config(env, i.guild_id!))) return reply("Run /setup tickets first.");
  return defer(env, ctx, i, async () => {
    await api(env, "POST", `/channels/${i.channel_id}/messages`, {
      embeds: [{ title: "Support", description: "Press the button to open a private ticket.", color: 0x5865f2 }],
      components: [{ type: 1, components: [{ type: 2, style: 1, label: "Open ticket", custom_id: "ticket:open" }] }],
    });
    return "Panel posted.";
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
        ],
      });
    } catch (err) {
      await env.DB.prepare("DELETE FROM tickets WHERE id = ?").bind(row.id).run();
      throw err;
    }
    await env.DB.prepare("UPDATE tickets SET channel_id = ? WHERE id = ?").bind(channel.id, row.id).run();
    await api(env, "POST", `/channels/${channel.id}/messages`, {
      content: `<@${user.id}> <@&${cfg.staff_role_id}>`,
      allowed_mentions: { users: [user.id], roles: [cfg.staff_role_id] },
      embeds: [{ description: "Describe your problem and staff will reply.", color: 0x5865f2 }],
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
