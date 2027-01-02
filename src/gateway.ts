import { DurableObject } from "cloudflare:workers";
import { type Env, type User, type PrefixMessage, api, send, avatarUrl, sometimes } from "./discord.ts";
import * as xp from "./xp.ts";
import { createJobs, startJob, runJob } from "./bulk.ts";
import * as gw from "./gwstore.ts";
import * as bl from "./blocks.ts";
import * as lg from "./logs.ts";
import { greet, type Greeting } from "./messages.ts";
import { spring, daily, type Trap, type Hit } from "./honeypot.ts";
import { respond, matches, type Responder } from "./autoresponder.ts";
import * as sn from "./snipe.ts";
import { star, sameEmoji, type Board } from "./starboard.ts";
import { rejail } from "./jail.ts";
import { giveJoinRoles } from "./autorole.ts";
import { ratingStatus } from "./rate.ts";
import * as afk from "./afk.ts";
import * as rm from "./remind.ts";
import * as ar from "./antiraid.ts";
import * as st from "./sticky.ts";
import * as ld from "./lockdown.ts";
import { levelUpCard, leaderboardCard, rankCard, type Entry, type Rank } from "./card.ts";

const GATEWAY_URL = "https://gateway.discord.gg";
const MESSAGES = 1 << 9; // guild messages
const CONTENT = 1 << 15; // their text, needed for b! commands; must be switched on in the Developer Portal
const REACTIONS = 1 << 10; // for /snipe reaction and the starboard
const MEMBERS = 1 << 1; // member joins; must be switched on in the Developer Portal
// For the server logs: who is in voice, and the audit log (which needs View Audit Log).
const LOGS = (1 << 0) | (1 << 2) | (1 << 7);
// Tried in order: each time Discord refuses a switched-off intent, the next set is used.
const INTENTS = [MESSAGES | CONTENT | MEMBERS, MESSAGES | CONTENT, MESSAGES | MEMBERS, MESSAGES].map((set) => set | REACTIONS | LOGS);
const FATAL = [4004, 4010, 4011, 4012, 4013, 4014];
const TICK = 30_000;

/**
 * Keeps one connection to Discord open. An alarm every 30 seconds keeps the object in memory,
 * reconnects when needed, and sends queued level-up messages.
 */
export class Gateway extends DurableObject<Env> {
  private ws: WebSocket | null = null;
  private beat: ReturnType<typeof setInterval> | null = null;
  private seq: number | null = null;
  private acked = true;
  private online = false; // identified, so Discord accepts a status
  private connecting = false;
  private traps = new Set<string>(); // honeypot channels, kept here so each message needs no database read
  private responders = new Map<string, Responder[]>();
  private boards = new Map<string, Board>();
  private answered = new Map<string, number>(); // so one trigger can't be spammed in a channel
  private sprung = new Map<string, number>(); // who was just caught, so a burst of spam counts once
  private announced = new Map<string, number>(); // AFK notices just sent, so pings don't repeat them

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    xp.createTables(this.ctx.storage.sql);
    createJobs(this.ctx.storage.sql);
    gw.createGiveawayTables(this.ctx.storage.sql);
    bl.createBlockTables(this.ctx.storage.sql);
    sn.createSnipeTables(this.ctx.storage.sql);
    lg.createLogTables(this.ctx.storage.sql);
    afk.createAfkTables(this.ctx.storage.sql);
    rm.createReminderTables(this.ctx.storage.sql);
    ar.createRaidTables(this.ctx.storage.sql);
    st.createStickyTables(this.ctx.storage.sql);
    ld.createLockdownTables(this.ctx.storage.sql);
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS replies (id INTEGER PRIMARY KEY AUTOINCREMENT, job TEXT, at INTEGER)");
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS starring (message_id TEXT PRIMARY KEY, job TEXT)");
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS hiding (id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT, role_id TEXT, channel_id TEXT)");
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS greets (id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT, kind TEXT, user TEXT, at INTEGER)");
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS hits (id INTEGER PRIMARY KEY AUTOINCREMENT, hit TEXT, at INTEGER)");
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS commands (id INTEGER PRIMARY KEY AUTOINCREMENT, message TEXT, at INTEGER)");
  }

  // Called by the cron trigger and /register.
  async ensure(retryContent = false, version?: string): Promise<void> {
    // Holding the Discord connection can keep this object on old code after a deploy, so restart it.
    if (version && this.env.VERSION && version !== this.env.VERSION.id) this.ctx.abort("new version deployed");
    if (retryContent && (await this.ctx.storage.get("step"))) {
      await this.ctx.storage.delete(["step", "noContent", "session", "seq", "resumeUrl", "retryAt"]);
      this.seq = null;
      this.drop();
      await this.ctx.storage.setAlarm(Date.now() + 1000);
    }
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + 1000);
  }

  async alarm(): Promise<void> {
    await this.ctx.storage.setAlarm(Date.now() + TICK);
    // Before connecting, so no message arrives ahead of the list.
    const due = await this.trapsChanged().catch((err) => (console.error(err), []));
    await this.watchChanged().catch((err) => console.error(err));
    const retryAt = (await this.ctx.storage.get<number>("retryAt")) ?? 0;
    if (!this.ws && Date.now() >= retryAt) await this.open().catch((err) => this.status("error", String(err)));
    if (this.seq !== null && this.seq !== (await this.ctx.storage.get("seq"))) await this.ctx.storage.put("seq", this.seq);
    await this.runHits();
    const raid = await ar.runRaids(this.env, this.ctx.storage.sql).catch((err) => (console.error(err), null));
    if (raid !== null) await this.wakeBy(raid);
    for (const trap of due.slice(0, 2)) await daily(this.env, trap).catch((err) => console.error(err));
    await this.runCommands();
    await this.runGreets();
    await this.runReplies();
    await this.runStars();
    await this.runHiding();
    if (await ld.runLockdowns(this.env, this.ctx.storage.sql)) await this.wakeBy(Date.now() + 3000);
    if (await afk.runNotices(this.env, this.ctx.storage.sql)) await this.wakeBy(Date.now() + 2000);
    const reminder = await rm.runReminders(this.env, this.ctx.storage.sql);
    if (reminder !== null) await this.wakeBy(reminder);
    const sticky = await st.runStickies(this.env, this.ctx.storage.sql);
    if (sticky !== null) await this.wakeBy(Math.max(sticky, Date.now() + 1000));
    if (await st.snapshot(this.env, this.ctx.storage.sql)) await this.wakeBy(Date.now() + 2000);
    sn.forgetOld(this.ctx.storage.sql);
    lg.forgetOldLogs(this.ctx.storage.sql);
    if (await lg.flushLogs(this.env, this.ctx.storage.sql)) await this.wakeBy(Date.now() + 2000);
    await this.flush();
    // Bulk role jobs come back sooner than the normal tick.
    if (await runJob(this.env, this.ctx.storage.sql)) await this.ctx.storage.setAlarm(Date.now() + 10_000);
    const next = await gw.tick(this.env, this.ctx.storage.sql);
    if (next !== null) await this.wakeBy(next);
  }

  /** Reloads the honeypot list. Returns those whose daily job is due. */
  async trapsChanged(): Promise<Trap[]> {
    const { results } = await this.env.DB.prepare("SELECT * FROM honeypots WHERE guild_id NOT IN (SELECT guild_id FROM disabled_modules WHERE module = 'Honeypot')").all<Trap>();
    this.traps = new Set(results.map((t) => t.channel_id));
    return results.filter((t) => t.daily_at <= Date.now() && /"(warmer|name|chaos)"/.test(t.options));
  }

  /** Reloads the autoresponders and starboards. */
  async watchChanged(): Promise<void> {
    const { results } = await this.env.DB.prepare("SELECT * FROM responders WHERE guild_id NOT IN (SELECT guild_id FROM disabled_modules WHERE module = 'Autoresponder')").all<Responder>();
    this.responders = new Map();
    for (const r of results) this.responders.set(r.guild_id, [...(this.responders.get(r.guild_id) ?? []), r]);
    const boards = await this.env.DB.prepare("SELECT * FROM starboards").all<Board>();
    this.boards = new Map(boards.results.map((b) => [b.guild_id, b]));
  }

  // Used by /afk and /remind.
  goAway(user: string, reason: string) { return afk.setAway(this.ctx.storage.sql, user, reason); }
  async comeBack(user: string, name: string) {
    const was = afk.comeBack(this.ctx.storage.sql, user, name);
    if (was) await this.wakeBy(Date.now());
    return was;
  }
  away(user: string) { return afk.isAway(this.ctx.storage.sql, user); }
  leaveNote(user: string, n: afk.Note) { return afk.leaveNote(this.ctx.storage.sql, user, n); }
  async remind(user: string, channel: string, name: string, due: number): Promise<boolean> {
    const added = rm.addReminder(this.ctx.storage.sql, user, channel, name, due);
    if (added) await this.wakeBy(due * 1000);
    return added;
  }

  reminders(user: string) { return rm.listReminders(this.ctx.storage.sql, user); }
  unremind(user: string, id: number) { rm.removeReminder(this.ctx.storage.sql, user, id); }

  // Used by /lockdown.
  async lockdownStart(guild: string, report: string, list: ld.Target[]) {
    const result = ld.startLockdown(this.ctx.storage.sql, guild, report, list);
    if (result === "ok") await this.wakeBy(Date.now());
    return result;
  }
  async lockdownEnd(guild: string, report: string) {
    const result = ld.endLockdown(this.ctx.storage.sql, guild, report);
    if (result === "ok") await this.wakeBy(Date.now());
    return result;
  }

  // Used by the dashboard.
  stickyRoles(guild: string) { return st.rolesOn(this.ctx.storage.sql, guild); }
  async setStickyRoles(guild: string, on: boolean) {
    st.switchRoles(this.ctx.storage.sql, guild, on);
    if (on) await this.wakeBy(Date.now());
  }
  stickies(guild: string) { return st.stickies(this.ctx.storage.sql, guild); }
  async setSticky(guild: string, channel: string, text: string) {
    const added = st.setSticky(this.ctx.storage.sql, guild, channel, text);
    if (added) await this.wakeBy(Date.now());
    return added;
  }
  removeSticky(guild: string, channel: string) { return st.removeSticky(this.env, this.ctx.storage.sql, guild, channel); }

  raidConfig(guild: string) { return ar.raidConfig(this.ctx.storage.sql, guild); }
  setRaidConfig(guild: string, config: ar.RaidConfig) { ar.setRaidConfig(this.ctx.storage.sql, guild, config); }

  snipe(channel: string, kind: sn.SnipeKind) { return sn.lastSnipe(this.ctx.storage.sql, channel, kind); }

  async hideChannels(guild: string, role: string, channels: string[]): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM hiding WHERE guild_id = ?", guild);
    for (const id of channels) this.ctx.storage.sql.exec("INSERT INTO hiding (guild_id, role_id, channel_id) VALUES (?, ?, ?)", guild, role, id);
    await this.wakeBy(Date.now());
  }

  private async runHiding(): Promise<void> {
    const sql = this.ctx.storage.sql;
    const queued = sql.exec("SELECT * FROM hiding ORDER BY id LIMIT 8").toArray() as any[];
    for (const h of queued) {
      sql.exec("DELETE FROM hiding WHERE id = ?", h.id);
      // No seeing, sending or joining voice.
      await api(this.env, "PUT", `/channels/${h.channel_id}/permissions/${h.role_id}`, { type: 0, allow: "0", deny: String((1n << 10n) | (1n << 11n) | (1n << 20n)) }, "Jail setup")
        .catch((err) => console.error(err));
    }
    if (queued.length === 8) await this.wakeBy(Date.now() + 5000);
  }

  private async runReplies(): Promise<void> {
    const sql = this.ctx.storage.sql;
    const queued = sql.exec("SELECT * FROM replies ORDER BY id LIMIT 4").toArray() as any[];
    for (const r of queued) {
      sql.exec("DELETE FROM replies WHERE id = ?", r.id);
      if (Date.now() - r.at < 60_000) await respond(this.env, JSON.parse(r.job)).catch((err) => console.error(err));
    }
    if (queued.length === 4) await this.wakeBy(Date.now() + 2000);
  }

  private async runStars(): Promise<void> {
    const sql = this.ctx.storage.sql;
    const queued = sql.exec("SELECT * FROM starring LIMIT 3").toArray() as any[];
    for (const s of queued) {
      sql.exec("DELETE FROM starring WHERE message_id = ?", s.message_id);
      await star(this.env, JSON.parse(s.job)).catch((err) => console.error(err));
    }
    if (queued.length === 3) await this.wakeBy(Date.now() + 3000);
  }

  private async runHits(): Promise<void> {
    const sql = this.ctx.storage.sql;
    const queued = sql.exec("SELECT * FROM hits ORDER BY id LIMIT 3").toArray() as any[];
    for (const h of queued.slice(0, 2)) {
      sql.exec("DELETE FROM hits WHERE id = ?", h.id);
      if (Date.now() - h.at > 600_000) continue;
      const hit = JSON.parse(h.hit) as Hit;
      await spring(this.env, hit, lg.logChannels(sql, hit.guild_id).honeypot).catch((err) => console.error(err));
    }
    if (queued.length > 2) await this.wakeBy(Date.now() + 1000);
  }

  private async wakeBy(at: number): Promise<void> {
    const set = await this.ctx.storage.getAlarm();
    if (set === null || at < set) await this.ctx.storage.setAlarm(at);
  }

  // Used by /blacklist and the dashboard.
  blockList(guild: string, area: bl.Area) { return bl.blocks(this.ctx.storage.sql, guild, area); }
  blockSet(guild: string, area: bl.Area, kind: bl.BlockKind, target: string, on: boolean) { return bl.setBlock(this.ctx.storage.sql, guild, area, kind, target, on); }
  isBlocked(guild: string, area: bl.Area, who: { user?: string; roles?: string[]; channel?: string }) { return bl.blocked(this.ctx.storage.sql, guild, area, who); }

  // Used by the dashboard.
  logChannels(guild: string) { return lg.logChannels(this.ctx.storage.sql, guild); }
  setLogChannels(guild: string, chosen: lg.LogChannels) { lg.setLogChannels(this.ctx.storage.sql, guild, chosen); }

  // Used by /gw.
  gwDraft(draft: gw.Draft) { return gw.createDraft(this.ctx.storage.sql, draft); }
  gwGet(guild: string, id: string) { return gw.get(this.ctx.storage.sql, guild, id); }
  gwUpdate(guild: string, id: string, changes: Partial<gw.Draft>) { return gw.update(this.ctx.storage.sql, guild, id, changes); }
  gwPeople(guild: string, id: string, page: number) { return gw.participants(this.ctx.storage.sql, guild, id, page); }
  async gwClaim(guild: string, id: string, user: string) {
    const result = gw.claim(this.ctx.storage.sql, guild, id, user);
    if (result.good) await this.wakeBy(Date.now() + 2000);
    return result;
  }
  gwList(guild: string, state: "active" | "ended") { return gw.list(this.ctx.storage.sql, guild, state); }
  gwEnter(guild: string, id: string, user: string, roles: string[], hasTag: boolean) { return gw.enter(this.ctx.storage.sql, guild, id, user, roles, hasTag); }
  gwHosts(guild: string) { return gw.hosts(this.ctx.storage.sql, guild); }
  gwToggleHost(guild: string, role: string) { return gw.toggleHost(this.ctx.storage.sql, guild, role); }
  gwReroll(guild: string, id: string, amount: number) {
    return gw.reroll(this.env, this.ctx.storage.sql, guild, id, amount).finally(() => this.wakeBy(Date.now() + 2000));
  }
  gwDelete(guild: string, id: string, state: "active" | "draft" = "active") {
    const found = gw.get(this.ctx.storage.sql, guild, id);
    if (!found || found.state !== state) return null;
    gw.remove(this.ctx.storage.sql, id);
    return found;
  }
  async gwStart(guild: string, id: string): Promise<string | null> {
    const why = await gw.start(this.env, this.ctx.storage.sql, guild, id);
    const g = gw.get(this.ctx.storage.sql, guild, id);
    if (!why && g) await this.wakeBy(g.ends_at * 1000);
    return why;
  }

  async startBulk(guild: string, role: string, botsOnly: boolean, channel: string): Promise<boolean> {
    const started = startJob(this.ctx.storage.sql, guild, role, botsOnly, channel);
    if (started) await this.ctx.storage.setAlarm(Date.now() + 2000);
    return started;
  }

  private async intents(): Promise<number> {
    return INTENTS[(await this.ctx.storage.get<number>("step")) ?? 0] ?? (MESSAGES | REACTIONS | LOGS);
  }

  private async offNote(): Promise<string> {
    const on = await this.intents();
    const off = [!(on & CONTENT) && "message content", !(on & MEMBERS) && "server members"].filter(Boolean);
    return off.length ? `ready, ${off.join(" and ")} intent is off` : "ready";
  }

  /** Whether Discord tells us when someone joins. */
  async seesJoins(): Promise<boolean> {
    return !!((await this.intents()) & MEMBERS);
  }

  private async runGreets(): Promise<void> {
    const sql = this.ctx.storage.sql;
    const queued = sql.exec("SELECT * FROM greets ORDER BY id LIMIT 4").toArray() as any[];
    for (const g of queued) {
      sql.exec("DELETE FROM greets WHERE id = ?", g.id);
      if (Date.now() - g.at > 600_000) continue;
      await greet(this.env, g.guild_id, g.kind as Greeting, JSON.parse(g.user)).catch((err) => console.error(err));
    }
    if (queued.length === 4) await this.wakeBy(Date.now() + 2000);
  }

  private async queueGreet(guild: string, kind: Greeting, user: unknown): Promise<void> {
    this.ctx.storage.sql.exec("INSERT INTO greets (guild_id, kind, user, at) VALUES (?, ?, ?, ?)", guild, kind, JSON.stringify(user), Date.now());
    await this.wakeBy(Date.now());
  }

  private async runCommands(): Promise<void> {
    const sql = this.ctx.storage.sql;
    const queued = sql.exec("SELECT * FROM commands ORDER BY id LIMIT 5").toArray() as any[];
    for (const c of queued) {
      sql.exec("DELETE FROM commands WHERE id = ?", c.id);
      if (Date.now() - c.at > 60_000) continue; // too old to be worth running
      await this.env.SELF.run(JSON.parse(c.message) as PrefixMessage).catch((err) => console.error(err));
    }
    if (queued.length === 5) await this.ctx.storage.setAlarm(Date.now());
  }

  private async status(state: string, detail = ""): Promise<void> {
    await this.env.DB.prepare("INSERT OR REPLACE INTO bot_status (id, state, detail, updated_at) VALUES (1, ?, ?, ?)")
      .bind(state, detail.slice(0, 300), Math.floor(Date.now() / 1000)).run();
  }

  private async open(): Promise<void> {
    if (this.connecting) return;
    this.connecting = true;
    try {
      const resume = await this.ctx.storage.get<string>("resumeUrl");
      const res = await fetch(`${resume?.replace("wss://", "https://") ?? GATEWAY_URL}/?v=10&encoding=json`, { headers: { Upgrade: "websocket" } });
      const ws = res.webSocket;
      if (!ws) throw new Error(`Gateway refused the connection: ${res.status}`);
      ws.accept();
      this.ws = ws;
      this.acked = true;
      ws.addEventListener("message", (e) => this.onMessage(ws, e.data as string).catch((err) => console.error(err)));
      ws.addEventListener("close", (e) => this.onClose(ws, e.code));
      ws.addEventListener("error", () => this.onClose(ws, 0));
    } catch (err) {
      await this.ctx.storage.delete("resumeUrl");
      throw err;
    } finally {
      this.connecting = false;
    }
  }

  /** Puts the average /rate score in the bot's status. */
  async showRating(): Promise<void> {
    if (!this.online) return; // READY calls this again once connected
    const text = await ratingStatus(this.env).catch((err) => (console.error(err), null));
    if (text === null) return;
    this.send(3, { since: null, status: "online", afk: false, activities: text ? [{ type: 4, name: "Custom Status", state: text }] : [] });
  }

  private send(op: number, d: unknown): void {
    this.ws?.send(JSON.stringify({ op, d }));
  }

  private drop(): void {
    const ws = this.ws;
    this.ws = null;
    this.online = false;
    if (this.beat) clearInterval(this.beat);
    this.beat = null;
    try { ws?.close(4900, "reconnecting"); } catch { /* already closed */ } // 4900 keeps the session resumable
  }

  private async onClose(ws: WebSocket, code: number): Promise<void> {
    if (ws !== this.ws) return;
    this.drop();
    const step = (await this.ctx.storage.get<number>("step")) ?? 0;
    if (code === 4014 && step < INTENTS.length - 1) {
      // An intent is off in the portal: carry on without what it powers rather than losing everything.
      await this.ctx.storage.put("step", step + 1);
      await this.ctx.storage.delete(["session", "seq", "resumeUrl"]);
      this.seq = null;
    } else if (FATAL.includes(code)) {
      // Usually a bad token. Retrying quickly would get the token reset by Discord.
      await this.ctx.storage.put("retryAt", Date.now() + 3600_000);
      await this.ctx.storage.delete(["session", "seq", "resumeUrl"]);
    } else if (code === 4007 || code === 4009) {
      await this.ctx.storage.delete(["session", "seq", "resumeUrl"]);
    }
    await this.status("disconnected", `close code ${code}`);
  }

  private async onMessage(ws: WebSocket, raw: string): Promise<void> {
    if (ws !== this.ws) return;
    const { op, d, s, t } = JSON.parse(raw);
    if (s !== null && s !== undefined) this.seq = s;

    // Honeypot messages are left out: the honeypot deletes them and has its own log.
    if (op === 0 && d && !(t === "MESSAGE_CREATE" && this.traps.has(d.channel_id)) && lg.watch(this.ctx.storage.sql, t, d)) {
      await this.wakeBy(Date.now() + 1000);
    }

    // Any message but mine pushes a sticky one down.
    if (t === "MESSAGE_CREATE" && d.author?.id !== this.env.DISCORD_APPLICATION_ID) {
      const due = st.bump(this.ctx.storage.sql, d.channel_id);
      if (due !== null) await this.wakeBy(due);
    }

    if (op === 10) { // hello
      if (this.beat) clearInterval(this.beat);
      this.beat = setInterval(() => {
        if (!this.acked) return this.drop(); // dead connection; the alarm reconnects
        this.acked = false;
        this.send(1, this.seq);
      }, d.heartbeat_interval);
      const session = await this.ctx.storage.get<string>("session");
      const seq = this.seq ?? (await this.ctx.storage.get<number>("seq"));
      const intents = await this.intents();
      // A resumed session keeps its old intents, so start over when they differ.
      if (session && seq !== undefined && seq !== null && intents === (await this.ctx.storage.get("intents"))) {
        this.send(6, { token: this.env.DISCORD_TOKEN, session_id: session, seq });
      } else {
        this.seq = null;
        await this.ctx.storage.put("intents", intents);
        this.send(2, { token: this.env.DISCORD_TOKEN, intents, properties: { os: "linux", browser: "bot", device: "bot" } });
      }
    } else if (op === 11) {
      this.acked = true;
    } else if (op === 1) {
      this.send(1, this.seq);
    } else if (op === 7) {
      this.drop();
    } else if (op === 9) { // invalid session
      if (!d) {
        await this.ctx.storage.delete(["session", "seq", "resumeUrl"]);
        await this.ctx.storage.put("retryAt", Date.now() + 5000);
        this.seq = null;
      }
      this.drop();
    } else if (t === "READY") {
      await this.ctx.storage.put({ session: d.session_id, resumeUrl: d.resume_gateway_url });
      await this.status("connected", await this.offNote());
      this.online = true;
      await this.showRating();
    } else if (t === "RESUMED") {
      await this.status("connected", "resumed");
      this.online = true;
      await this.showRating();
    } else if (t === "GUILD_MEMBER_ADD") {
      await rejail(this.env, d.guild_id, d.user.id).catch((err) => console.error(err));
      if (!d.user.bot) {
        const joined = ar.watchJoin(this.ctx.storage.sql, d.guild_id, d.user.id);
        if (joined.work) await this.ctx.storage.setAlarm(Date.now());
        // Raiders get no roles and no welcome.
        if (!joined.hold) {
          await st.restoreRoles(this.env, this.ctx.storage.sql, d.guild_id, d.user.id).catch((err) => console.error(err));
          await giveJoinRoles(this.env, d.guild_id, d.user.id).catch((err) => console.error(err));
          await this.queueGreet(d.guild_id, "greet", d.user);
        }
      }
    } else if (t === "GUILD_MEMBER_UPDATE") {
      if (!d.user.bot) st.remember(this.ctx.storage.sql, d.guild_id, d.user.id, d.roles);
    } else if (t === "MESSAGE_DELETE" || t === "MESSAGE_UPDATE") {
      sn.watchSnipes(this.ctx.storage.sql, t, d);
    } else if (t === "MESSAGE_REACTION_ADD" || t === "MESSAGE_REACTION_REMOVE") {
      sn.watchSnipes(this.ctx.storage.sql, t, d);
      const board = this.boards.get(d.guild_id);
      if (board && sameEmoji(board, d.emoji)) {
        const job = { guild_id: d.guild_id, channel_id: d.channel_id, message_id: d.message_id };
        this.ctx.storage.sql.exec("INSERT OR REPLACE INTO starring (message_id, job) VALUES (?, ?)", d.message_id, JSON.stringify(job));
        await this.wakeBy(Date.now() + 2000); // a short wait gathers several reactions into one update
      }
    } else if (t === "MESSAGE_CREATE" && d.type >= 8 && d.type <= 11) {
      // Discord's own "someone boosted the server" notices.
      if (d.guild_id) await this.queueGreet(d.guild_id, "boost", d.author);
    } else if (t === "MESSAGE_CREATE" && d.guild_id && this.traps.has(d.channel_id)) {
      // Nobody is immune. Real bots and Discord's own notices are left alone.
      if (d.author.bot || d.webhook_id || (d.type !== 0 && d.type !== 19)) return;
      const key = `${d.guild_id}:${d.author.id}`;
      if (Date.now() - (this.sprung.get(key) ?? 0) < 60_000) return;
      this.sprung.set(key, Date.now());
      const hit: Hit = { guild_id: d.guild_id, channel_id: d.channel_id, message_id: d.id, user: d.author, roles: d.member?.roles ?? [] };
      this.ctx.storage.sql.exec("INSERT INTO hits (hit, at) VALUES (?, ?)", JSON.stringify(hit), Date.now());
      await this.ctx.storage.setAlarm(Date.now());
    } else if (t === "MESSAGE_CREATE") {
      sn.watchSnipes(this.ctx.storage.sql, t, d);
      if (d.guild_id && !d.author.bot && !d.webhook_id && (d.type === 0 || d.type === 19)) {
        const who = { user: d.author.id, roles: d.member?.roles ?? [], channel: d.channel_id };
        if (!bl.blocked(this.ctx.storage.sql, d.guild_id, "giveaways", who)) gw.countMessage(this.ctx.storage.sql, d.guild_id, d.author.id); // for giveaway requirements
        let work = !bl.blocked(this.ctx.storage.sql, d.guild_id, "leveling", who) && xp.addMessage(this.ctx.storage.sql, d.guild_id, d.author.id, d.channel_id, Date.now(), Math.random(), who.roles);
        if (afk.watchAfk(this.ctx.storage.sql, d, this.announced)) work = true;
        if (/^b!\S/i.test(d.content ?? "")) {
          const message: PrefixMessage = {
            id: d.id, guild_id: d.guild_id, channel_id: d.channel_id, content: d.content,
            author: { id: d.author.id }, member: { roles: d.member?.roles ?? [] }, mentions: d.mentions ?? [],
          };
          this.ctx.storage.sql.exec("INSERT INTO commands (message, at) VALUES (?, ?)", JSON.stringify(message), Date.now());
          work = true;
        } else {
          const found = this.responders.get(d.guild_id)?.find((r) => matches(r, d.content ?? ""));
          const key = found && `${d.channel_id}:${found.trigger}`;
          if (found && Date.now() - (this.answered.get(key!) ?? 0) >= 5000) {
            this.answered.set(key!, Date.now());
            const job = { guild_id: d.guild_id, channel_id: d.channel_id, message_id: d.id, user: d.author, response: found.response };
            this.ctx.storage.sql.exec("INSERT INTO replies (job, at) VALUES (?, ?)", JSON.stringify(job), Date.now());
            work = true;
          }
        }
        if (work) await this.ctx.storage.setAlarm(Date.now()); // handle it now, not at the next tick
      }
    }
  }

  // Sent from the alarm, not the socket handler, so each batch gets fresh request limits.
  private async flush(): Promise<void> {
    const sql = this.ctx.storage.sql;
    const queued = sql.exec("SELECT * FROM pending ORDER BY id LIMIT 5").toArray() as any[];
    for (const p of queued) {
      sql.exec("DELETE FROM pending WHERE id = ?", p.id);
      try {
        for (const r of xp.rewards(sql, p.guild_id).filter((r) => r.level <= p.level)) {
          await api(this.env, "PUT", `/guilds/${p.guild_id}/members/${p.user_id}/roles/${r.role_id}`).catch((err) => console.error(err));
        }
        // The message still goes out if the picture can't be drawn.
        const file = await api<User>(this.env, "GET", `/users/${p.user_id}`)
          .then(async (u) => ({ name: "levelup.png", data: await levelUpCard(avatarUrl(u), p.level - 1, p.level) }))
          .catch((err) => (console.error(err), undefined));
        await send(this.env, "POST", `/channels/${p.channel_id}/messages`, {
          kind: "bare", text: `<@${p.user_id}> has reached level **${p.level}**. GG!`, ping: p.user_id, file, tip: sometimes(this.env),
        });
      } catch (err) {
        console.error(err);
      }
    }
  }

  // Used by the slash commands.
  rank(guild: string, user: string) { return xp.rank(this.ctx.storage.sql, guild, user); }
  leaderboard(guild: string, offset: number) { return xp.leaderboard(this.ctx.storage.sql, guild, offset); }
  drawLeaderboard(entries: Entry[]) { return leaderboardCard(entries); }
  drawRank(card: Rank) { return rankCard(card); }
  async selfTest() { return (await levelUpCard("https://cdn.discordapp.com/embed/avatars/0.png", 1, 2)).length; }
  levelSettings(guild: string) { return xp.settings(this.ctx.storage.sql, guild); }
  rewards(guild: string) { return xp.rewards(this.ctx.storage.sql, guild); }
  boosts(guild: string) { return xp.boosts(this.ctx.storage.sql, guild); }
  setBoost(guild: string, kind: xp.Boost["kind"], target: string, multiplier: number) { return xp.setBoost(this.ctx.storage.sql, guild, kind, target, multiplier); }
  setXp(guild: string, user: string, amount: number) { xp.setXp(this.ctx.storage.sql, guild, user, amount); }
  changeXp(guild: string, user: string, by: number) { return xp.changeXp(this.ctx.storage.sql, guild, user, by); }
  resetXp(guild: string) { xp.resetXp(this.ctx.storage.sql, guild); }
  configure(guild: string, change: { enabled?: boolean; channel?: string | null }) { xp.configure(this.ctx.storage.sql, guild, change); }
  setReward(guild: string, level: number, role: string | null) { xp.setReward(this.ctx.storage.sql, guild, level, role); }
}
