import { advance, defaults, elapsed, initialTimer, labels, normalize, pause, snapshot, start, threshold, validTimer, WEEK } from '../shared/timer.ts';
import type { Config, ReminderKind, TimerState } from '../shared/timer.ts';
import { buildReport, createSession, dayString, record, recordCrossed } from '../shared/history.ts';
import type { Action, Board, ClientMessage, DailyReport, Hall, ServerMessage, Session } from '../shared/types.ts';

const API = (import.meta.env.VITE_SYNC_URL || (import.meta.env.DEV ? 'http://127.0.0.1:8787' : '')).replace(/\/$/, '');
const prefix = 'agendaTimer.web.v1.';
function read<T>(storage: Storage, key: string, fallback: T): T {
  try { return JSON.parse(storage.getItem(prefix + key) || 'null') ?? fallback; } catch { return fallback; }
}
function write(storage: Storage, key: string, data: unknown) {
  try { storage.setItem(prefix + key, JSON.stringify(data)); } catch { /* private browsing/quota: timing still works */ }
}
export class AgendaStore {
  private listeners = new Set<() => void>();
  private version = 0;
  private local: Hall;
  private sessions: Session[];
  private engines = new Map<string, TimerState>();
  private socket?: WebSocket;
  private retry?: ReturnType<typeof setTimeout>;
  private commandTimeout?: ReturnType<typeof setTimeout>;
  private retryCount = 0;
  private lastPong = Date.now();
  private offset = 0;
  private clockSynced = false;
  private wake?: WakeLockSentinel;
  private desktop?: Notification;
  private lastPurge = 0;
  private pendingId = '';
  board?: Board;
  code = '';
  hallId = 'local';
  connection: 'solo' | 'connecting' | 'connected' | 'disconnected' = 'solo';
  peers = 0;
  pending = false;
  popup?: { kind: ReminderKind; preview: boolean; hallName: string; config: Config };
  toast = '';
  notifications = read(localStorage, 'notifications', false);
  readonly canNotify = 'Notification' in window && 'silent' in Notification.prototype && window.isSecureContext;
  readonly canSync = Boolean(API);
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => this.listeners.delete(fn); };
  getVersion = () => this.version;

  constructor() {
    const saved: unknown = read(sessionStorage, 'timer', null);
    this.local = { id: 'local', name: '我的議程廳', revision: 0,
      timer: validTimer(saved) ? { ...saved, config: normalize(saved.config) } : initialTimer(normalize(read(localStorage, 'config', defaults))) };
    const history: unknown = read(localStorage, 'history', []);
    this.sessions = Array.isArray(history) ? history.filter((s: Session) => typeof s?.startedAt === 'number' && s.startedAt >= Date.now() - WEEK && Array.isArray(s.events)) : [];
    this.tick();
    setInterval(() => this.tick(), 250);
    setInterval(() => {
      if (this.socket?.readyState !== WebSocket.OPEN) return;
      if (Date.now() - this.lastPong > 65_000) this.socket.close();
      else this.socket.send('ping');
    }, 25_000);
    document.addEventListener('visibilitychange', () => {
      this.tick();
      if (!document.hidden) {
        this.syncClock(); this.updateWake();
        if (this.code && (!this.socket || this.socket.readyState === WebSocket.CLOSED)) this.connect();
      }
    });
    window.addEventListener('online', () => { if (this.code) this.connect(); });
    window.addEventListener('offline', () => {
      if (!this.code) return;
      clearTimeout(this.retry);
      const socket = this.socket; this.socket = undefined; socket?.close();
      this.connection = 'disconnected'; this.pending = false; this.emit();
    });
    const hash = new URLSearchParams(location.hash.slice(1));
    const resumed = read<{ code?: string; hallId?: string }>(sessionStorage, 'board', {});
    const code = hash.get('board') || resumed.code;
    if (code) {
      this.hallId = hash.get('hall') || resumed.hallId || '';
      queueMicrotask(() => this.joinBoard(code).catch(e => this.message(e.message)));
    }
  }
  emit() { this.version++; for (const fn of this.listeners) fn(); }
  get now() { return Date.now() + (this.board ? this.offset : 0); }
  get hall(): Hall {
    const remote = this.board?.halls.find(h => h.id === this.hallId);
    return remote ? { ...remote, timer: this.engines.get(remote.id) || remote.timer } : this.local;
  }
  get state() { return snapshot(this.hall.timer, this.now); }
  get canOperate() { return !this.pending && (!this.board || this.connection === 'connected'); }
  get config() { return this.hall.timer.config; }
  get halls(): Hall[] { return this.board?.halls.map(h => ({ ...h, timer: this.engines.get(h.id) || h.timer })) || []; }
  get primaryLabel() {
    return ({ idle: '開始議程', running: '暫停／休息', paused: '繼續計時', finished: '準備下一場' })[this.hall.timer.status];
  }
  message(text: string) { this.toast = text; this.emit(); setTimeout(() => { if (this.toast === text) { this.toast = ''; this.emit(); } }, 5500); }
  private persist() {
    write(sessionStorage, 'timer', this.local.timer);
    write(localStorage, 'config', this.local.timer.config);
    write(localStorage, 'history', this.sessions);
  }
  private tick() {
    const now = this.now;
    if (this.board) {
      for (const [id, timer] of this.engines) {
        const kind = advance(timer, now);
        if (kind && id === this.hallId) this.remind(kind);
      }
    } else {
      const before = structuredClone(this.local.timer);
      const kind = advance(this.local.timer, now);
      if (kind) {
        const session = this.sessions.find(s => s.id === before.generation);
        if (session) recordCrossed(session, before, this.local.timer);
        this.persist(); this.remind(kind); this.updateWake();
      }
    }
    if (Date.now() - this.lastPurge > 60_000) {
      this.sessions = this.sessions.filter(s => s.startedAt >= Date.now() - WEEK);
      write(localStorage, 'history', this.sessions); this.lastPurge = Date.now();
    }
    this.emit();
  }
  primary() {
    if (!this.canOperate) return;
    const status = this.hall.timer.status;
    this.action(status === 'running' ? 'pause' : status === 'finished' ? 'reset' : 'start');
  }
  action(action: Action, config?: Config) {
    if (!this.canOperate) return;
    if (this.board) {
      const hall = this.board.halls.find(h => h.id === this.hallId)!;
      this.send({ type: 'command', id: crypto.randomUUID(), hallId: hall.id, revision: hall.revision, action, config });
      return;
    }
    this.tick();
    const now = Date.now();
    const timer = this.local.timer;
    if (action === 'start' && timer.status !== 'idle' && timer.status !== 'paused') return;
    if (action === 'pause' && timer.status !== 'running') return;
    let session = this.sessions.find(s => s.id === timer.generation);
    if (action === 'start') {
      const idle = timer.status === 'idle'; start(timer, now);
      if (idle) { session = createSession(this.local, now); this.sessions.push(session); }
      else if (session) record(session, 'resume', now, timer);
    } else if (action === 'pause') {
      pause(timer, now); if (session) record(session, 'pause', now, timer);
    } else if (action === 'reset' || action === 'configure') {
      if (session && session.endedAt === null) record(session, 'reset', now, timer);
      this.local.timer = initialTimer(config || timer.config); this.popup = undefined;
    }
    this.persist(); this.updateWake(); this.emit();
  }
  configure(config: Config) {
    if (this.state.active || !this.canOperate) return;
    const normalized = normalize(config);
    if (JSON.stringify(normalized) !== JSON.stringify(this.config)) this.action('configure', normalized);
  }
  preview(kind: ReminderKind) {
    if (this.popup && !this.popup.preview) return;
    this.popup = { kind, preview: true, hallName: this.hall.name, config: this.config }; this.emit();
  }
  dismiss() { this.popup = undefined; this.desktop?.close(); this.emit(); }
  private remind(kind: ReminderKind) {
    this.popup = { kind, preview: false, hallName: this.hall.name, config: this.config };
    if (this.canNotify && this.notifications && Notification.permission === 'granted' && !document.hasFocus()) {
      try {
        this.desktop?.close();
        this.desktop = new Notification(`${this.hall.name} · ${labels[kind]}`, {
          body: kind === 'sessionEnd' ? '本場議程已結束。' : '請確認並舉牌提醒講者。', silent: true,
          tag: 'agenda-timer', icon: new URL('icon.svg', document.baseURI).href,
        });
        this.desktop.onclick = () => { window.focus(); this.desktop?.close(); };
      } catch { /* central reminder remains available */ }
    }
  }
  async toggleNotifications() {
    if (!this.canNotify) { this.message('此瀏覽器不支援靜音桌面通知，仍會顯示中央提醒。'); return; }
    if (this.notifications) { this.notifications = false; }
    else {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') { this.message('未開啟桌面通知，中央提醒仍會正常顯示。'); return; }
      this.notifications = true;
    }
    write(localStorage, 'notifications', this.notifications); this.emit();
  }
  private async updateWake() {
    if (this.hall.timer.status !== 'running' || document.hidden) {
      await this.wake?.release(); this.wake = undefined; return;
    }
    if (!('wakeLock' in navigator) || this.wake && !this.wake.released) return;
    try {
      const lock = await navigator.wakeLock.request('screen');
      if (this.hall.timer.status !== 'running' || document.hidden) await lock.release();
      else this.wake = lock;
    } catch { /* unsupported/battery saving mode */ }
  }
  async createBoard(name: string, hallName: string) {
    const response = await fetch(`${API}/api/boards`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, hallName, config: this.config }) });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || '建立失敗');
    this.hallId = body.hallId;
    await this.joinBoard(body.board.code);
  }
  async joinBoard(raw: string) {
    if (!API) throw new Error('連線服務尚未設定');
    const code = raw.toUpperCase().replace(/[\s-]/g, '');
    if (!/^[A-Z2-9]{12}$/.test(code)) throw new Error('請輸入 12 碼看板代碼');
    const response = await fetch(`${API}/api/boards/${code}/report?day=${dayString()}`);
    if (!response.ok) { const data = await response.json(); throw new Error(data.error || '找不到此看板'); }
    if (this.code && this.code !== code) {
      const old = this.socket; this.socket = undefined; old?.close(); this.board = undefined; this.engines.clear();
    }
    this.code = code; this.connection = 'connecting'; this.retryCount = 0;
    this.connect(); this.emit();
  }
  private connect() {
    if (!this.code || this.socket?.readyState === WebSocket.OPEN || this.socket?.readyState === WebSocket.CONNECTING) return;
    clearTimeout(this.retry);
    const ws = new WebSocket(`${API.replace(/^http/, 'ws')}/api/boards/${this.code}/connect`);
    this.socket = ws;
    ws.onopen = () => { this.retryCount = 0; this.lastPong = Date.now(); this.clockSynced = false; this.syncClock(); };
    ws.onmessage = event => {
      if (event.data === 'pong') { this.lastPong = Date.now(); return; }
      let data: ServerMessage;
      try { data = JSON.parse(event.data); } catch { return; }
      if (data.type === 'state') {
        if (!this.clockSynced) this.offset = data.serverNow - Date.now();
        for (const hall of data.board.halls) {
          const previous = this.engines.get(hall.id);
          const timer = structuredClone(hall.timer);
          if (previous?.generation === timer.generation) timer.delivered = previous.delivered;
          else { timer.delivered = []; advance(timer, Date.now() + this.offset); }
          this.engines.set(hall.id, timer);
        }
        this.board = data.board; this.peers = data.peers; this.connection = 'connected';
        if (!data.board.halls.some(h => h.id === this.hallId)) this.hallId = data.board.halls[0].id;
        write(sessionStorage, 'board', { code: this.code, hallId: this.hallId });
        this.updateWake(); this.tick();
      } else if (data.type === 'clock') {
        if (Date.now() - data.clientTime < 2000) { this.offset = data.serverNow - (data.clientTime + Date.now()) / 2; this.clockSynced = true; }
      } else if (data.type === 'presence') this.peers = data.peers;
      else if (data.type === 'ack') {
        if (data.id === this.pendingId) { this.pending = false; clearTimeout(this.commandTimeout); }
        if (data.hallId) this.hallId = data.hallId;
      } else if (data.type === 'error') {
        this.pending = false; clearTimeout(this.commandTimeout); this.message(data.message);
      }
      this.emit();
    };
    ws.onclose = event => {
      if (this.socket !== ws || !this.code) return;
      this.socket = undefined; this.pending = false; this.connection = 'disconnected'; this.emit();
      if (event.code === 1000 && event.reason.includes('到期') || event.reason.includes('未使用')) { this.message('此看板已到期，請建立新的看板。'); return; }
      this.retry = setTimeout(() => this.connect(), Math.min(15_000, 1000 * 2 ** this.retryCount++));
    };
    ws.onerror = () => { this.connection = 'disconnected'; this.emit(); };
  }
  private syncClock() { if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ type: 'sync', clientTime: Date.now() })); }
  private send(data: ClientMessage & { id: string }) {
    if (this.socket?.readyState !== WebSocket.OPEN) { this.message('連線尚未恢復，請稍候再操作'); return; }
    this.pending = true; this.pendingId = data.id; this.socket.send(JSON.stringify(data)); this.emit();
    clearTimeout(this.commandTimeout);
    this.commandTimeout = setTimeout(() => { this.pending = false; this.message('操作尚未確認，請檢查連線與看板狀態。'); }, 8000);
  }
  addHall(name: string) {
    if (!this.canOperate) return;
    if (!name.trim()) throw new Error('請輸入議程廳名稱');
    this.send({ type: 'addHall', id: crypto.randomUUID(), name, config: defaults });
  }
  selectHall(id: string) {
    if (!this.board?.halls.some(h => h.id === id)) return;
    this.hallId = id; this.popup = undefined;
    const timer = this.engines.get(id); if (timer) advance(timer, this.now);
    write(sessionStorage, 'board', { code: this.code, hallId: id }); this.updateWake(); this.emit();
  }
  leaveBoard() {
    this.code = ''; this.board = undefined; this.connection = 'solo'; this.hallId = 'local'; this.popup = undefined;
    clearTimeout(this.retry); this.socket?.close(); this.socket = undefined; this.engines.clear(); this.pending = false;
    write(sessionStorage, 'board', {});
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    this.updateWake(); this.tick();
  }
  async copyInvite() {
    const url = new URL(location.href); url.hash = new URLSearchParams({ board: this.code }).toString();
    try { await navigator.clipboard.writeText(url.href); this.message('看板連結已複製，分享給其他廳的工作人員即可。'); }
    catch { this.message(`看板代碼：${this.code}`); }
  }
  async report(day: string): Promise<DailyReport> {
    if (this.board) {
      const response = await fetch(`${API}/api/boards/${this.code}/report?day=${encodeURIComponent(day)}`);
      const result = await response.json(); if (!response.ok) throw new Error(result.error || '無法取得紀錄'); return result;
    }
    return buildReport({ name: '我的議程紀錄', halls: [this.local] }, this.sessions, day, Date.now());
  }
}
export const store = new AgendaStore();
