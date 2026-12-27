/** Giveaway data and drawing. Runs inside the Durable Object, so entries and draws never race. */
import { type Env, api, send, embeds, ok, note } from "./discord.ts";
import { view, claimButton, type Giveaway } from "./gwview.ts";

type Sql = { exec(query: string, ...bindings: unknown[]): { toArray(): any[] } };
export type Draft = Omit<Giveaway, "id" | "state" | "ends_at" | "created" | "message_id">;
export type ListKind = "role" | "user";

/** How long a preview waits to be started. */
export const PREVIEW_SECONDS = 900;
const now = () => Math.floor(Date.now() / 1000);
export const today = () => new Date().toISOString().slice(0, 10);

export function createGiveawayTables(sql: Sql): void {
  sql.exec("CREATE TABLE IF NOT EXISTS gw (id TEXT PRIMARY KEY, guild_id TEXT, state TEXT, ends_at INTEGER, created INTEGER, data TEXT)");
  sql.exec("CREATE TABLE IF NOT EXISTS entries (giveaway TEXT, user_id TEXT, weight INTEGER, PRIMARY KEY (giveaway, user_id))");
  // claimed: 1 has the prize, 0 still has time to claim, -1 ran out of time.
  sql.exec("CREATE TABLE IF NOT EXISTS won (giveaway TEXT, user_id TEXT, claimed INTEGER, claim_by INTEGER, PRIMARY KEY (giveaway, user_id))");
  sql.exec("CREATE TABLE IF NOT EXISTS hosts (guild_id TEXT, role_id TEXT, PRIMARY KEY (guild_id, role_id))");
  sql.exec("CREATE TABLE IF NOT EXISTS blacklist (guild_id TEXT, kind TEXT, target TEXT, PRIMARY KEY (guild_id, target))");
  sql.exec("CREATE TABLE IF NOT EXISTS activity (guild_id TEXT, user_id TEXT, day TEXT, n INTEGER, PRIMARY KEY (guild_id, user_id))");
  // DMs and winner roles wait here so one run never makes too many requests.
  sql.exec("CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, user_id TEXT, text TEXT)");
}

/** One row per member; the count starts again when the day changes. */
export function countMessage(sql: Sql, guild: string, user: string, day = today()): void {
  sql.exec("INSERT INTO activity VALUES (?, ?, ?, 1) ON CONFLICT (guild_id, user_id) DO UPDATE SET n = CASE WHEN day = excluded.day THEN n + 1 ELSE 1 END, day = excluded.day", guild, user, day);
}

const read = (row: any): Giveaway => ({ ...JSON.parse(row.data), id: row.id, guild_id: row.guild_id, state: row.state, ends_at: row.ends_at, created: row.created });
export function get(sql: Sql, guild: string, id: string): Giveaway | null {
  const row = sql.exec("SELECT * FROM gw WHERE id = ? AND guild_id = ?", id, guild).toArray()[0];
  return row ? read(row) : null;
}

function save(sql: Sql, g: Giveaway): void {
  const { id, guild_id, state, ends_at, created, ...data } = g;
  sql.exec("INSERT OR REPLACE INTO gw VALUES (?, ?, ?, ?, ?, ?)", id, guild_id, state, ends_at, created, JSON.stringify(data));
}

/** Changes a preview. Running giveaways can't be edited. */
export function update(sql: Sql, guild: string, id: string, changes: Partial<Draft>): Giveaway | null {
  const g = get(sql, guild, id);
  if (!g || g.state !== "draft") return null;
  const next = { ...g, ...changes };
  save(sql, next);
  return next;
}

export const entryCount = (sql: Sql, id: string): number => sql.exec("SELECT COUNT(*) AS n FROM entries WHERE giveaway = ?", id).toArray()[0].n;
const winners = (sql: Sql, id: string): string[] => sql.exec("SELECT user_id FROM won WHERE giveaway = ? AND claimed >= 0", id).toArray().map((r) => r.user_id);

export function remove(sql: Sql, id: string): void {
  sql.exec("DELETE FROM gw WHERE id = ?", id);
  sql.exec("DELETE FROM entries WHERE giveaway = ?", id);
  sql.exec("DELETE FROM won WHERE giveaway = ?", id);
}

export function createDraft(sql: Sql, draft: Draft): Giveaway {
  // Forget previews nobody confirmed, and finished giveaways too old to reroll.
  for (const old of sql.exec("SELECT id FROM gw WHERE (state = 'draft' AND created < ?) OR (state = 'ended' AND ends_at < ?)", now() - PREVIEW_SECONDS, now() - 30 * 86400).toArray()) remove(sql, old.id);
  const id = [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const g: Giveaway = { ...draft, id, state: "draft", ends_at: 0, created: now(), message_id: null };
  save(sql, g);
  return g;
}

/** Posts a confirmed preview. Returns why it couldn't, or null. */
export async function start(env: Env, sql: Sql, guild: string, id: string): Promise<string | null> {
  const g = get(sql, guild, id);
  if (!g || g.state !== "draft") return "That preview is no longer waiting to be started.";
  const live: Giveaway = { ...g, state: "active", ends_at: now() + g.duration };
  save(sql, live); // claimed before posting, so a double click can't post it twice
  try {
    const sent = await api<{ id: string }>(env, "POST", `/channels/${g.channel_id}/messages`, view(live, 0));
    save(sql, { ...live, message_id: sent.id });
    return null;
  } catch (err) {
    console.error(err);
    save(sql, g);
    return `I couldn't post in <#${g.channel_id}>. Let me view it, send messages and embed links there.`;
  }
}

export const blacklisted = (sql: Sql, guild: string, user: string, roles: string[]): boolean =>
  sql.exec("SELECT kind, target FROM blacklist WHERE guild_id = ?", guild).toArray()
    .some((b) => (b.kind === "user" ? b.target === user : roles.includes(b.target)));

export interface Entry { text: string; good: boolean; refresh?: { path: string; message: ReturnType<typeof view> } }

export function enter(sql: Sql, guild: string, id: string, user: string, roles: string[], hasTag: boolean): Entry {
  const g = get(sql, guild, id);
  if (!g || g.state !== "active" || g.ends_at <= now()) return { text: "That giveaway has ended.", good: false };
  let text: string;
  if (sql.exec("SELECT 1 FROM entries WHERE giveaway = ? AND user_id = ?", id, user).toArray().length) {
    sql.exec("DELETE FROM entries WHERE giveaway = ? AND user_id = ?", id, user);
    text = "You left the giveaway.";
  } else {
    if (blacklisted(sql, guild, user, roles)) return { text: "You're not allowed to enter giveaways here.", good: false };
    if (!g.bypass_role || !roles.includes(g.bypass_role)) {
      if (g.required_role && !roles.includes(g.required_role)) return { text: `You need the <@&${g.required_role}> role to enter.`, good: false };
      if (g.server_tag && !hasTag) return { text: "You need to wear this server's tag to enter.", good: false };
      if (g.daily) {
        const sent: number = sql.exec("SELECT n FROM activity WHERE guild_id = ? AND user_id = ? AND day = ?", guild, user, today()).toArray()[0]?.n ?? 0;
        if (sent < g.daily) return { text: `You need ${g.daily} messages today to enter. You have ${sent}.`, good: false };
      }
    }
    const weight = g.roles.filter((r) => roles.includes(r.id)).reduce((sum, r) => sum + r.entries, 0) || 1;
    sql.exec("INSERT INTO entries VALUES (?, ?, ?)", id, user, weight);
    text = `You're in with ${weight} ${weight === 1 ? "entry" : "entries"}. Good luck!`;
  }
  return { text, good: true, refresh: g.message_id ? { path: `/channels/${g.channel_id}/messages/${g.message_id}`, message: view(g, entryCount(sql, id)) } : undefined };
}

export function participants(sql: Sql, guild: string, id: string, page: number) {
  if (!get(sql, guild, id)) return null;
  const total = entryCount(sql, id);
  const pages = Math.max(1, Math.ceil(total / 20));
  const at = Math.min(Math.max(page, 0), pages - 1);
  const rows: { user_id: string; weight: number }[] = sql.exec("SELECT user_id, weight FROM entries WHERE giveaway = ? ORDER BY rowid LIMIT 20 OFFSET ?", id, at * 20).toArray();
  return { rows, total, page: at, pages };
}

const queue = (sql: Sql, kind: "dm" | "role", user: string, text: string) => void sql.exec("INSERT INTO outbox (kind, user_id, text) VALUES (?, ?, ?)", kind, user, text);
const link = (g: Giveaway) => `https://discord.com/channels/${g.guild_id}/${g.channel_id}/${g.message_id}`;
const mentions = (users: string[]) => users.map((w) => `<@${w}>`).join(", ");

const giveRole = (sql: Sql, g: Giveaway, user: string) => {
  if (g.winner_role) queue(sql, "role", user, `/guilds/${g.guild_id}/members/${user}/roles/${g.winner_role}`);
};

/** Picks up to `amount` members, by entry weight, who haven't won this one before and may still win. */
async function draw(env: Env, sql: Sql, g: Giveaway, amount: number, random = Math.random): Promise<string[]> {
  const pool: { user_id: string; weight: number }[] = sql.exec(
    "SELECT user_id, weight FROM entries WHERE giveaway = ? AND user_id NOT IN (SELECT user_id FROM won WHERE giveaway = ?)", g.id, g.id).toArray();
  const picked: string[] = [];
  let lookups = 0;
  while (picked.length < amount && pool.length && lookups++ < 30) {
    let ticket = random() * pool.reduce((sum, e) => sum + e.weight, 0);
    let at = pool.findIndex((e) => (ticket -= e.weight) < 0);
    if (at < 0) at = pool.length - 1;
    const [{ user_id }] = pool.splice(at, 1);
    let roles: string[] = [];
    try {
      roles = (await api<{ roles?: string[] }>(env, "GET", `/guilds/${g.guild_id}/members/${user_id}`)).roles ?? [];
    } catch (err) {
      if (String(err).includes(": 404 ")) continue; // left the server
      console.error(err);
    }
    if (blacklisted(sql, g.guild_id, user_id, roles)) continue;
    sql.exec("INSERT OR IGNORE INTO won VALUES (?, ?, ?, ?)", g.id, user_id, g.claim ? 0 : 1, g.claim ? now() + g.claim : null);
    if (!g.claim) giveRole(sql, g, user_id);
    picked.push(user_id);
  }
  return picked;
}

async function announce(env: Env, g: Giveaway, picked: string[], text: string): Promise<void> {
  const claim = picked.length && g.claim ? `\nPress **Claim prize** before <t:${now() + g.claim}:f> (<t:${now() + g.claim}:R>) or someone else gets it.` : "";
  await api(env, "POST", `/channels/${g.channel_id}/messages`, {
    content: picked.map((w) => `<@${w}>`).join(" "),
    embeds: embeds(picked.length ? ok(text + claim) : note(text)),
    components: claim ? claimButton(g.id) : [],
    allowed_mentions: { users: picked },
    ...(g.message_id && { message_reference: { message_id: g.message_id, fail_if_not_exists: false } }),
  }).catch((err) => console.error(err));
}

const patch = (env: Env, sql: Sql, g: Giveaway) => g.message_id
  ? api(env, "PATCH", `/channels/${g.channel_id}/messages/${g.message_id}`, view(g, entryCount(sql, g.id), winners(sql, g.id))).catch((err) => console.error(err))
  : Promise.resolve();

async function finish(env: Env, sql: Sql, g: Giveaway): Promise<void> {
  const done: Giveaway = { ...g, state: "ended" };
  save(sql, done); // first, so it can't be drawn twice
  const picked = await draw(env, sql, done, done.winners);
  await patch(env, sql, done);
  await announce(env, done, picked, picked.length ? `Congratulations ${mentions(picked)}! You won **${g.prize}**.` : `Nobody could win the giveaway for **${g.prize}**, so there's no winner.`);
  if (g.dm_winner) for (const w of picked) queue(sql, "dm", w, `You won **${g.prize}**! ${link(g)}`);
  if (g.dm_host) queue(sql, "dm", g.host_id, `Your giveaway for **${g.prize}** ended. Winners: ${mentions(picked) || "nobody"}. ${link(g)}`);
}

/** New winners for a finished giveaway. Returns how many were picked. */
export async function reroll(env: Env, sql: Sql, guild: string, id: string, amount: number): Promise<number | null> {
  const g = get(sql, guild, id);
  if (!g || g.state !== "ended") return null;
  const picked = await draw(env, sql, g, amount);
  if (!picked.length) return 0;
  await patch(env, sql, g);
  await announce(env, g, picked, `Reroll! Congratulations ${mentions(picked)}, you won **${g.prize}**.`);
  if (g.dm_winner) for (const w of picked) queue(sql, "dm", w, `You won **${g.prize}** in a reroll! ${link(g)}`);
  return picked.length;
}

export function claim(sql: Sql, guild: string, id: string, user: string): { text: string; good: boolean } {
  const g = get(sql, guild, id);
  const row = g && sql.exec("SELECT claimed, claim_by FROM won WHERE giveaway = ? AND user_id = ?", id, user).toArray()[0];
  if (!g || !row) return { text: "This prize isn't yours to claim.", good: false };
  if (row.claimed === 1) return { text: "You already claimed it.", good: false };
  if (row.claimed === -1 || row.claim_by < now()) return { text: "Your time to claim ran out.", good: false };
  sql.exec("UPDATE won SET claimed = 1 WHERE giveaway = ? AND user_id = ?", id, user);
  giveRole(sql, g, user);
  if (g.dm_host) queue(sql, "dm", g.host_id, `<@${user}> claimed **${g.prize}**. ${link(g)}`);
  return { text: `You claimed **${g.prize}**! <@${g.host_id}> will sort you out.`, good: true };
}

export function list(sql: Sql, guild: string, state: "active" | "ended"): { id: string; prize: string }[] {
  return sql.exec("SELECT * FROM gw WHERE guild_id = ? AND state = ? ORDER BY ends_at DESC LIMIT 100", guild, state).toArray()
    .map((row) => ({ id: row.id, prize: read(row).prize }));
}

export const hosts = (sql: Sql, guild: string): string[] => sql.exec("SELECT role_id FROM hosts WHERE guild_id = ?", guild).toArray().map((r) => r.role_id);

/** Returns true if the role can now host, false if it was removed. */
export function toggleHost(sql: Sql, guild: string, role: string): boolean {
  if (hosts(sql, guild).includes(role)) {
    sql.exec("DELETE FROM hosts WHERE guild_id = ? AND role_id = ?", guild, role);
    return false;
  }
  sql.exec("INSERT INTO hosts VALUES (?, ?)", guild, role);
  return true;
}

/** Returns true if the target is now blacklisted, false if it was taken off. */
export function toggleBlacklist(sql: Sql, guild: string, kind: ListKind, target: string): boolean {
  if (sql.exec("SELECT 1 FROM blacklist WHERE guild_id = ? AND target = ?", guild, target).toArray().length) {
    sql.exec("DELETE FROM blacklist WHERE guild_id = ? AND target = ?", guild, target);
    return false;
  }
  sql.exec("INSERT INTO blacklist VALUES (?, ?, ?)", guild, kind, target);
  return true;
}

export const blacklist = (sql: Sql, guild: string): { kind: ListKind; target: string }[] =>
  sql.exec("SELECT kind, target FROM blacklist WHERE guild_id = ? ORDER BY kind, target", guild).toArray();

/** Ends what is due, moves on unclaimed prizes and empties the outbox. Returns when to run next, in ms, or null. */
export async function tick(env: Env, sql: Sql): Promise<number | null> {
  const due = sql.exec("SELECT * FROM gw WHERE state = 'active' AND ends_at <= ? ORDER BY ends_at LIMIT 1", now()).toArray()[0];
  const late = !due && sql.exec("SELECT w.giveaway, w.user_id, g.guild_id FROM won w JOIN gw g ON g.id = w.giveaway WHERE w.claimed = 0 AND w.claim_by < ? LIMIT 1", now()).toArray()[0];
  if (due) await finish(env, sql, read(due));
  else if (late) {
    sql.exec("UPDATE won SET claimed = -1 WHERE giveaway = ? AND user_id = ?", late.giveaway, late.user_id);
    const g = get(sql, late.guild_id, late.giveaway)!;
    const picked = await draw(env, sql, g, 1);
    await patch(env, sql, g);
    await announce(env, g, picked, `<@${late.user_id}> didn't claim **${g.prize}** in time.` + (picked.length ? ` The new winner is ${mentions(picked)}!` : " There's nobody else to give it to."));
    if (g.dm_winner) for (const w of picked) queue(sql, "dm", w, `You won **${g.prize}**! Claim it here: ${link(g)}`);
  } else {
    for (const job of sql.exec("SELECT * FROM outbox ORDER BY id LIMIT 8").toArray()) {
      sql.exec("DELETE FROM outbox WHERE id = ?", job.id);
      try {
        if (job.kind === "role") await api(env, "PUT", job.text);
        else {
          const channel = await api<{ id: string }>(env, "POST", "/users/@me/channels", { recipient_id: job.user_id });
          await send(env, "POST", `/channels/${channel.id}/messages`, note(job.text));
        }
      } catch (err) {
        console.error(err); // closed DMs, or a role above mine
      }
    }
  }
  if (sql.exec("SELECT 1 FROM outbox LIMIT 1").toArray().length) return Date.now() + 2000;
  const next = sql.exec("SELECT MIN(at) AS at FROM (SELECT MIN(ends_at) AS at FROM gw WHERE state = 'active' UNION ALL SELECT MIN(claim_by) + 1 FROM won WHERE claimed = 0)").toArray()[0]?.at;
  return next ? Math.max(next * 1000, Date.now() + 1000) : null;
}
