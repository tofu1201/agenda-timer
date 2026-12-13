import { DurableObject } from 'cloudflare:workers';
import { advance, defaults, delay, finish, initialTimer, normalize, pause, restoreSessionStartedAt, start, threshold, WEEK } from '../shared/timer.ts';
import { buildReport, createSession, record, recordCrossed } from '../shared/history.ts';
import type { Board, ClientMessage, Hall, ServerMessage, Session } from '../shared/types.ts';

interface Env { BOARDS: DurableObjectNamespace<AgendaBoard> }
const allowedOrigins = new Set(['https://tofu1201.github.io', 'http://127.0.0.1:5173', 'http://127.0.0.1:4173', 'http://localhost:5173']);
const json = (data: unknown, status = 200) => Response.json(data, { status });
const name = (value: unknown, fallback: string) => typeof value === 'string' ? value.trim().slice(0, 64) || fallback : fallback;
const clone = <T,>(data: T): T => JSON.parse(JSON.stringify(data));

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = request.headers.get('Origin') ?? '';
    if (origin && !allowedOrigins.has(origin)) return json({ error: '此網站未獲允許連線' }, 403);
    const cors = (response: Response) => {
      const headers = new Headers(response.headers);
      if (origin) {
        headers.set('Access-Control-Allow-Origin', origin);
        headers.set('Vary', 'Origin');
      }
      headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      headers.set('Access-Control-Allow-Headers', 'Content-Type');
      headers.set('Cache-Control', 'no-store');
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    };
    if (request.method === 'OPTIONS') return cors(new Response(null, { status: 204 }));
    const url = new URL(request.url);
    if (url.pathname === '/health') return cors(json({ ok: true, retentionDays: 7, service: 'agenda-timer-sync' }));
    try {
      const activity = url.pathname.match(/^\/api\/event\/(connect|report)$/);
      if (activity) {
        const forwarded = new Request(`https://board/${activity[1]}${url.search}`, request);
        forwarded.headers.set('X-Activity-Board', 'yes');
        const response = await env.BOARDS.getByName('dedicated-activity-v1').fetch(forwarded);
        return activity[1] === 'connect' && response.status === 101 ? response : cors(response);
      }
      return cors(json({ error: '找不到此網址' }, 404));
    } catch (error) {
      console.error('Board request failed:', error instanceof Error ? error.message : 'unknown');
      return cors(json({ error: '無法處理此請求，請稍後重試' }, 400));
    }
  },
} satisfies ExportedHandler<Env>;

export class AgendaBoard extends DurableObject<Env> {
  private board: Board | null = null;
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec('CREATE TABLE IF NOT EXISTS board (id INTEGER PRIMARY KEY, data TEXT NOT NULL)');
      this.sql.exec('CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, data TEXT NOT NULL)');
      this.sql.exec('CREATE INDEX IF NOT EXISTS sessions_started ON sessions(started_at)');
      const saved = this.sql.exec<{ data: string }>('SELECT data FROM board WHERE id = 1').toArray()[0];
      if (saved) {
        const board: Board = JSON.parse(saved.data);
        this.board = board;
        let migrated = false;
        for (const hall of board.halls) {
          if (hall.timer.sessionStartedAt !== undefined) continue;
          const session = this.getSession(hall.timer.generation);
          if (restoreSessionStartedAt(hall.timer, session?.startedAt, board.lastActivity)) migrated = true;
        }
        if (migrated) this.save();
      }
    });
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    await this.maintain();
    if (!this.board && request.headers.get('X-Activity-Board') === 'yes') {
      this.board = { code: 'event', name: '本次活動', halls: [], createdAt: Date.now(), lastActivity: Date.now() };
      this.save(); await this.schedule();
    }
    if (!this.board) return json({ error: '看板不存在或已超過 7 天未使用，請重新建立' }, 404);
    if (path === '/connect') {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return json({ error: '需要 WebSocket 連線' }, 426);
      if (this.ctx.getWebSockets().length >= 60) return json({ error: '此看板人數已滿（60 人）' }, 429);
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1]);
      this.broadcastState();
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    if (path === '/report') {
      try {
        const day = new URL(request.url).searchParams.get('day') ?? '';
        const sessions = this.sql.exec<{ data: string }>('SELECT data FROM sessions ORDER BY started_at').toArray().map(row => JSON.parse(row.data) as Session);
        return json(buildReport(this.board, sessions, day, Date.now()));
      } catch (error) { return json({ error: error instanceof Error ? error.message : '無法匯出' }, 400); }
    }
    return json({ error: '找不到此網址' }, 404);
  }

  async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== 'string' || message.length > 4096) { socket.close(1009, '資料過大'); return; }
    let data: ClientMessage;
    try { data = JSON.parse(message); } catch { this.send(socket, { type: 'error', message: '資料格式不正確' }); return; }
    if (data.type === 'sync' && Number.isFinite(data.clientTime)) {
      this.send(socket, { type: 'clock', clientTime: data.clientTime, serverNow: Date.now() }); return;
    }
    await this.maintain();
    if (!this.board) { socket.close(1000, '看板已到期'); return; }
    const requestId = 'id' in data && typeof data.id === 'string' ? data.id.slice(0, 80) : '';
    try {
      if (data.type === 'addHall') {
        const hallName = name(data.name, '新議程廳');
        const existing = this.board.halls.find(h => h.name.normalize('NFKC').toLowerCase() === hallName.normalize('NFKC').toLowerCase());
        if (existing) { this.send(socket, { type: 'ack', id: requestId, hallId: existing.id }); this.sendState(socket); return; }
        if (this.board.halls.length >= 30) throw new Error('活動看板最多支援 30 個議程廳');
        const hall: Hall = { id: crypto.randomUUID(), name: hallName, revision: 0, timer: initialTimer(normalize(data.config)) };
        this.board.halls.push(hall);
        this.send(socket, { type: 'ack', id: requestId, hallId: hall.id });
      } else if (data.type === 'command') {
        const hall = this.board.halls.find(h => h.id === data.hallId);
        if (!hall) throw new Error('此議程廳不存在');
        if (hall.revision !== data.revision) throw new Error('此廳剛由其他人更新，已同步最新狀態，請再操作一次');
        const now = Date.now();
        const timer = hall.timer;
        let session = this.getSession(timer.generation);
        if (data.action === 'start') {
          if (timer.status !== 'idle' && timer.status !== 'paused') throw new Error('此廳目前無法開始，請先重設');
          const wasIdle = timer.status === 'idle';
          start(timer, now);
          if (wasIdle) session = createSession(hall, now);
          else if (session) record(session, 'resume', now, timer);
        } else if (data.action === 'pause') {
          if (timer.status !== 'running') throw new Error('此廳目前沒有在計時');
          pause(timer, now);
          if (session) record(session, 'pause', now, timer);
        } else if (data.action === 'reset') {
          if (session && session.endedAt === null) record(session, 'reset', now, timer);
          hall.timer = initialTimer(timer.config);
        } else if (data.action === 'delay') {
          if (timer.status !== 'idle') throw new Error('只有尚未開始的議程可以延後');
          delay(timer);
        } else if (data.action === 'finish') {
          if (timer.status !== 'running' && timer.status !== 'paused') throw new Error('此廳目前沒有進行中的議程');
          const before = clone(timer);
          finish(timer, now);
          if (session) { recordCrossed(session, before, timer); record(session, 'finish', now, timer); }
        } else if (data.action === 'configure') {
          if (timer.status === 'running' || timer.status === 'paused') throw new Error('計時中請先重設，再調整設定');
          hall.timer = initialTimer(normalize(data.config));
          hall.timer.delayed = Boolean(timer.delayed);
        } else throw new Error('不支援此操作');
        if (session) this.saveSession(session);
        hall.revision += 1;
        this.send(socket, { type: 'ack', id: requestId });
      } else throw new Error('不支援此訊息');
      this.board.lastActivity = Date.now();
      this.save();
      await this.schedule();
      this.broadcastState();
    } catch (error) {
      this.send(socket, { type: 'error', id: requestId, message: error instanceof Error ? error.message : '操作失敗' });
      this.sendState(socket);
    }
  }

  webSocketClose(socket: WebSocket, code: number, reason: string, wasClean: boolean) {
    try { socket.close(code === 1006 ? 1000 : code, reason); } catch { /* already closed */ }
    this.broadcast({ type: 'presence', peers: this.ctx.getWebSockets().filter(s => s !== socket && s.readyState === WebSocket.OPEN).length });
  }
  webSocketError(socket: WebSocket) { try { socket.close(1011, '連線中斷'); } catch { /* already closed */ } }
  async alarm() { await this.maintain(); this.broadcastState(); }

  private async maintain() {
    const now = Date.now();
    this.sql.exec('DELETE FROM sessions WHERE started_at < ?', now - WEEK);
    if (!this.board) return;
    if (this.board.lastActivity < now - WEEK) {
      for (const socket of this.ctx.getWebSockets()) socket.close(1000, '看板已超過 7 天未使用');
      this.board = null;
      this.sql.exec('DELETE FROM board'); this.sql.exec('DELETE FROM sessions');
      await this.ctx.storage.deleteAlarm(); return;
    }
    let changed = false;
    for (const hall of this.board.halls) {
      const before = clone(hall.timer);
      advance(hall.timer, now);
      if (before.delivered.length !== hall.timer.delivered.length) {
        const session = this.getSession(before.generation);
        if (session) { recordCrossed(session, before, hall.timer); this.saveSession(session); }
        changed = true;
      }
    }
    if (changed) this.save();
    await this.schedule();
  }
  private save() {
    this.sql.exec('INSERT INTO board(id, data) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data', JSON.stringify(this.board));
  }
  private getSession(id: string): Session | undefined {
    const row = this.sql.exec<{ data: string }>('SELECT data FROM sessions WHERE id = ?', id).toArray()[0];
    return row ? JSON.parse(row.data) : undefined;
  }
  private saveSession(session: Session) {
    this.sql.exec('INSERT INTO sessions(id, started_at, data) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data', session.id, session.startedAt, JSON.stringify(session));
  }
  private async schedule() {
    if (!this.board) return;
    let due = this.board.lastActivity + WEEK;
    const oldest = this.sql.exec<{ oldest: number | null }>('SELECT MIN(started_at) AS oldest FROM sessions').toArray()[0]?.oldest;
    if (oldest != null) due = Math.min(due, oldest + WEEK + 1);
    for (const hall of this.board.halls) {
      if (hall.timer.status !== 'running' || hall.timer.startedAt === null) continue;
      const next = ['fiveMinutes', 'twoMinutes', 'timeUp', 'sessionEnd'].find(k => !hall.timer.delivered.includes(k as never));
      if (next) due = Math.min(due, hall.timer.startedAt + threshold(next as never, hall.timer.config) - hall.timer.elapsedMs);
    }
    await this.ctx.storage.setAlarm(Math.max(Date.now() + 25, due));
  }
  private send(socket: WebSocket, message: ServerMessage) { try { socket.send(JSON.stringify(message)); } catch { /* reconnecting peer */ } }
  private broadcast(message: ServerMessage) { for (const socket of this.ctx.getWebSockets()) this.send(socket, message); }
  private sendState(socket: WebSocket) {
    if (this.board) this.send(socket, { type: 'state', board: this.board, serverNow: Date.now(), peers: this.ctx.getWebSockets().length });
  }
  private broadcastState() {
    if (this.board) this.broadcast({ type: 'state', board: this.board, serverNow: Date.now(), peers: this.ctx.getWebSockets().length });
  }
}
