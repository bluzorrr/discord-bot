import { DurableObject } from "cloudflare:workers";
import { type Env, api, embeds, ok } from "./discord.ts";
import * as xp from "./xp.ts";

const GATEWAY_URL = "https://gateway.discord.gg";
const INTENTS = 1 << 9; // guild messages: who wrote and where, not the text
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
  private connecting = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    xp.createTables(this.ctx.storage.sql);
  }

  // Called by the cron trigger and /register.
  async ensure(): Promise<void> {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + 1000);
  }

  async alarm(): Promise<void> {
    await this.ctx.storage.setAlarm(Date.now() + TICK);
    const retryAt = (await this.ctx.storage.get<number>("retryAt")) ?? 0;
    if (!this.ws && Date.now() >= retryAt) await this.open().catch((err) => this.status("error", String(err)));
    if (this.seq !== null && this.seq !== (await this.ctx.storage.get("seq"))) await this.ctx.storage.put("seq", this.seq);
    await this.flush();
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

  private send(op: number, d: unknown): void {
    this.ws?.send(JSON.stringify({ op, d }));
  }

  private drop(): void {
    const ws = this.ws;
    this.ws = null;
    if (this.beat) clearInterval(this.beat);
    this.beat = null;
    try { ws?.close(4900, "reconnecting"); } catch { /* already closed */ } // 4900 keeps the session resumable
  }

  private async onClose(ws: WebSocket, code: number): Promise<void> {
    if (ws !== this.ws) return;
    this.drop();
    if (FATAL.includes(code)) {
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

    if (op === 10) { // hello
      if (this.beat) clearInterval(this.beat);
      this.beat = setInterval(() => {
        if (!this.acked) return this.drop(); // dead connection; the alarm reconnects
        this.acked = false;
        this.send(1, this.seq);
      }, d.heartbeat_interval);
      const session = await this.ctx.storage.get<string>("session");
      const seq = this.seq ?? (await this.ctx.storage.get<number>("seq"));
      if (session && seq !== undefined && seq !== null) this.send(6, { token: this.env.DISCORD_TOKEN, session_id: session, seq });
      else this.send(2, { token: this.env.DISCORD_TOKEN, intents: INTENTS, properties: { os: "linux", browser: "bot", device: "bot" } });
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
      await this.status("connected", "ready");
    } else if (t === "RESUMED") {
      await this.status("connected", "resumed");
    } else if (t === "MESSAGE_CREATE") {
      if (d.guild_id && !d.author.bot && !d.webhook_id && (d.type === 0 || d.type === 19)) {
        xp.addMessage(this.ctx.storage.sql, d.guild_id, d.author.id, d.channel_id);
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
        await api(this.env, "POST", `/channels/${p.channel_id}/messages`, {
          embeds: embeds(ok(`<@${p.user_id}> reached level ${p.level}!`)), allowed_mentions: { parse: [] },
        });
      } catch (err) {
        console.error(err);
      }
    }
  }

  // Used by the slash commands.
  rank(guild: string, user: string) { return xp.rank(this.ctx.storage.sql, guild, user); }
  leaderboard(guild: string) { return xp.leaderboard(this.ctx.storage.sql, guild); }
  rewards(guild: string) { return xp.rewards(this.ctx.storage.sql, guild); }
  setXp(guild: string, user: string, amount: number) { xp.setXp(this.ctx.storage.sql, guild, user, amount); }
  configure(guild: string, change: { enabled?: boolean; channel?: string | null }) { xp.configure(this.ctx.storage.sql, guild, change); }
  setReward(guild: string, level: number, role: string | null) { xp.setReward(this.ctx.storage.sql, guild, level, role); }
}
