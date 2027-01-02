/** Ban appeals: a web form for banned people, and Accept and Deny buttons for the staff. Set up on the dashboard. */
import { type Env, type Interaction, api, embeds, has, no, PERM } from "./discord.ts";
import { page, escape } from "./theme.ts";
import { addCase, newCaseId } from "./moderation.ts";
import type { Session } from "./dashboard.ts";

export interface AppealConfig { enabled: boolean; channel: string | null; questions: string[]; days: number; intro: string }
export const APPEAL_DEFAULTS: AppealConfig = { enabled: false, channel: null, questions: ["Why were you banned?", "Why should you be unbanned?"], days: 30, intro: "" };
export const MAX_QUESTIONS = 5;
const ANSWER = 900;

interface Appeal { id: string; guild_id: string; user_id: string; answers: string; status: string; created_at: number; decided_at: number | null; reason: string | null }

const now = () => Math.floor(Date.now() / 1000);

export async function appealConfig(env: Env, guild: string): Promise<AppealConfig> {
  const row = await env.DB.prepare("SELECT data FROM appeal_config WHERE guild_id = ?").bind(guild).first<{ data: string }>();
  return { ...APPEAL_DEFAULTS, ...(row && JSON.parse(row.data)) };
}
export const saveAppealConfig = (env: Env, guild: string, config: AppealConfig) =>
  env.DB.prepare("INSERT OR REPLACE INTO appeal_config (guild_id, data) VALUES (?, ?)").bind(guild, JSON.stringify(config)).run();

export const appealLink = (env: Env, guild: string) => env.DASHBOARD_URL!.replace(/\/dashboard$/, `/appeal/${guild}`);

/** The public form. `session` is who signed in with Discord, if anyone. */
export async function appealPage(env: Env, req: Request, url: URL, guild: string, session: Session | null): Promise<Response> {
  const show = (body: string, status = 200) => page("Ban appeal", body, status);
  if (!session) {
    return show(`<p>Sign in with Discord to appeal a ban. This shows who you are, so nobody else can appeal for you.</p>
<p><a class="button" href="${env.DASHBOARD_URL}/login?next=${guild}">Sign in with Discord →</a></p>`);
  }
  const config = await appealConfig(env, guild);
  if (!config.enabled || !config.channel) return show("<p>This server isn't taking ban appeals.</p>", 404);
  const user = session.user_id;
  const ban = await api<{ reason: string | null }>(env, "GET", `/guilds/${guild}/bans/${user}`).catch(() => null);
  const last = await env.DB.prepare("SELECT * FROM appeals WHERE guild_id = ? AND user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1").bind(guild, user).first<Appeal>();
  if (!ban) {
    return show(last?.status === "accepted" ? "<p><b>Your appeal was accepted.</b> You can join the server again with an invite.</p>"
      : `<p>You aren't banned from this server, <b>${escape(session.username)}</b>.</p>`);
  }
  if (last?.status === "pending") return show("<p><b>Your appeal is waiting for the staff.</b> Come back to this page to see the answer.</p>");
  const again = last?.status === "denied" ? (last.decided_at ?? 0) + config.days * 86400 : 0;
  if (again > now()) {
    return show(`<p><b>Your appeal was denied.</b>${last!.reason ? ` Reason: ${escape(last!.reason)}` : ""}</p><p>You can appeal again on ${new Date(again * 1000).toUTCString().slice(5, 16)}.</p>`);
  }

  if (req.method === "POST") {
    const form = await req.formData().catch(() => new FormData());
    if (form.get("csrf") !== session.csrf) return show("<p>That form expired. Reload the page and try again.</p>", 403);
    const answers = config.questions.map((q, n) => [q, String(form.get(`q${n}`) ?? "").trim().slice(0, ANSWER)]);
    if (answers.some(([, a]) => !a)) return show("<p>Answer every question. Go back and try again.</p>", 400);
    const id = newCaseId() + newCaseId();
    // One waiting appeal each, even if the form is sent twice at once.
    const added = await env.DB.prepare("INSERT INTO appeals (id, guild_id, user_id, answers, status, created_at) SELECT ?1, ?2, ?3, ?4, 'pending', ?5 WHERE NOT EXISTS (SELECT 1 FROM appeals WHERE guild_id = ?2 AND user_id = ?3 AND status = 'pending') RETURNING id")
      .bind(id, guild, user, JSON.stringify(answers), now()).first();
    if (added) {
      try {
        await api(env, "POST", `/channels/${config.channel}/messages`, {
          embeds: [{
            title: "Ban appeal", color: 0xfee75c, timestamp: new Date().toISOString(),
            description: `<@${user}> (${session.username.replace(/([\\_*`~|>])/g, "\\$1")}) · ${user}\n**Ban reason:** ${(ban.reason ?? "None given").slice(0, 400)}`,
            fields: answers.map(([name, value]) => ({ name: name.slice(0, 256), value })),
          }],
          components: [{ type: 1, components: [
            { type: 2, style: 3, label: "Accept and unban", custom_id: `appeal:yes:${id}` },
            { type: 2, style: 4, label: "Deny", custom_id: `appeal:no:${id}` },
          ] }],
          allowed_mentions: { parse: [] },
        });
      } catch (err) {
        console.error(err);
        await env.DB.prepare("DELETE FROM appeals WHERE id = ?").bind(id).run();
        return show("<p>Your appeal couldn't be delivered. Try again later.</p>", 502);
      }
    }
    return new Response(null, { status: 303, headers: { location: appealLink(env, guild), "cache-control": "no-store" } });
  }

  const server = await api<{ name: string }>(env, "GET", `/guilds/${guild}`);
  return show(`<p>You're appealing your ban from <b>${escape(server.name)}</b> as <b>${escape(session.username)}</b>.</p>${config.intro ? `<p>${escape(config.intro).replaceAll("\n", "<br>")}</p>` : ""}
<form method="post" action="${url.pathname}"><input type="hidden" name="csrf" value="${session.csrf}"><section class="panel">
${config.questions.map((q, n) => `<label>${escape(q)}<textarea name="q${n}" rows="4" maxlength="${ANSWER}" required></textarea></label>`).join("")}
</section><p class="actions end"><button>Send appeal</button></p></form>`);
}

const quietly = (text: string) => Response.json({ type: 4, data: { flags: 64, embeds: embeds(no(text)) } });

/** Accept, Deny and the box for the reason of a denial. */
export async function appealButton(env: Env, i: Interaction): Promise<Response> {
  if (!has(env, i, PERM.BAN)) return quietly("You need the Ban Members permission.");
  const [, action, id] = i.data!.custom_id!.split(":");
  const found = await env.DB.prepare("SELECT * FROM appeals WHERE id = ? AND guild_id = ?").bind(id, i.guild_id).first<Appeal>();
  if (!found || found.status !== "pending") return quietly("That appeal has already been decided.");
  if (action === "no") {
    return Response.json({ type: 9, data: { custom_id: `appeal:denied:${id}`, title: "Deny this appeal", components: [
      { type: 18, label: "Reason", description: "Shown to them on the appeal page", component: { type: 4, style: 2, custom_id: "reason", max_length: 400, required: false } },
    ] } });
  }
  const accepted = action === "yes";
  const reason = String((i.data!.components?.[0] as any)?.component?.value ?? "").trim().slice(0, 400);
  // Only one person's decision counts.
  const mine = await env.DB.prepare("UPDATE appeals SET status = ?, decided_at = ?, decided_by = ?, reason = ? WHERE id = ? AND status = 'pending' RETURNING id")
    .bind(accepted ? "accepted" : "denied", now(), i.member!.user.id, reason || null, id).first();
  if (!mine) return quietly("That appeal has already been decided.");
  if (accepted) {
    try {
      await api(env, "DELETE", `/guilds/${i.guild_id}/bans/${found.user_id}`, undefined, "Ban appeal accepted");
      await addCase(env, i, newCaseId(), found.user_id, "unban", "Ban appeal accepted", undefined, null);
    } catch (err) {
      // Already unbanned by hand is fine; anything else puts the appeal back.
      if (!String(err).includes(": 404 ")) {
        console.error(err);
        await env.DB.prepare("UPDATE appeals SET status = 'pending', decided_at = NULL, decided_by = NULL WHERE id = ?").bind(id).run();
        return quietly("I couldn't unban them. Check that I have the Ban Members permission.");
      }
    }
  }
  const original = (i.message as any)?.embeds?.[0] ?? { title: "Ban appeal" };
  return Response.json({ type: 7, data: {
    embeds: [{ ...original, color: accepted ? 0x57f287 : 0xed4245, footer: { text: accepted ? "Accepted" : "Denied" } }, ...embeds({ kind: accepted ? "success" : "fail", text: `${accepted ? "Accepted and unbanned" : "Denied"} by <@${i.member!.user.id}>.${reason ? `\n**Reason:** ${reason}` : ""}` })],
    components: [], allowed_mentions: { parse: [] },
  } });
}
