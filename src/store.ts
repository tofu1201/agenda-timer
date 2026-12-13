import { advance, defaults, delay, elapsed, finish, initialTimer, labels, normalize, pause, snapshot, start, threshold, validTimer, WEEK } from '../shared/timer.ts';
import type { Config, ReminderKind, TimerState } from '../shared/timer.ts';
import { mergeServerTimer } from '../shared/sync.ts';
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
  private notificationsEnabled = read<boolean>(localStorage, 'notifications', false) === true;
  private lastPurge = 0;
  private pendingId = '';
  private soloTest = import.meta.env.DEV && new URLSearchParams(location.search).has('solo');
  board?: Board;
  code = '';
  hallId = 'local';
  connection: 'solo' | 'connecting' | 'connected' | 'disconnected' = 'solo';
  peers = 0;
  pending = false;
  popup?: { kind: ReminderKind; preview: boolean; hallName: string; config: Config };
  toast = '';
  readonly canNotify = 'Notification' in window && 'silent' in Notification.prototype && window.isSecureContext;
  readonly canSync = Boolean(API);
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => this.listeners.delete(fn); };
  getVersion = () => this.version;

  constructor() {
    const saved: unknown = this.soloTest || !API ? read(sessionStorage, 'timer', null) : null;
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
    const resumed = read<{ code?: string; hallId?: string }>(sessionStorage, 'board', {});
    if (API && !this.soloTest) {
      this.hallId = resumed.code === 'event' ? resumed.hallId || '' : '';
      this.code = 'event'; this.connection = 'connecting';
      queueMicrotask(() => this.connect());
    }
  }
  emit() { this.version++; for (const fn of this.listeners) fn(); }
  get now() { return Date.now() + (this.board ? this.offset : 0); }
  get hall(): Hall {
    const remote = this.board?.halls.find(h => h.id === this.hallId);
    return remote ? { ...remote, timer: this.engines.get(remote.id) || remote.timer } : this.local;
  }
  get state() { return snapshot(this.hall.timer, this.now); }
  get notifications() { return this.notificationsEnabled && this.canNotify && Notification.permission === 'granted'; }
  get canOperate() { return !this.pending && (this.board ? this.connection === 'connected' && this.board.halls.some(h => h.id === this.hallId) : this.soloTest || !API); }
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
    if (action === 'delay' && timer.status !== 'idle') return;
    if (action === 'finish' && timer.status !== 'running' && timer.status !== 'paused') return;
    let session = this.sessions.find(s => s.id === timer.generation);
    if (action === 'start') {
      const idle = timer.status === 'idle'; start(timer, now);
      if (idle) { session = createSession(this.local, now); this.sessions.push(session); }
      else if (session) record(session, 'resume', now, timer);
    } else if (action === 'pause') {
      pause(timer, now); if (session) record(session, 'pause', now, timer);
    } else if (action === 'delay') {
      delay(timer);
    } else if (action === 'finish') {
      finish(timer, now); if (session) record(session, 'finish', now, timer);
      this.dismiss();
    } else if (action === 'reset' || action === 'configure') {
      if (session && session.endedAt === null) record(session, 'reset', now, timer);
      this.local.timer = initialTimer(config || timer.config);
      if (action === 'configure') this.local.timer.delayed = timer.delayed;
      this.popup = undefined;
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
    if (this.notifications) this.showNotification(`${this.hall.name} · ${labels[kind]}`,
      kind === 'sessionEnd' || kind === 'timeUp' && this.config.qaMinutes === 0
        ? '本場預定時間已到，請確認是否仍在進行。' : '請確認並舉牌提醒講者。');
  }
  private showNotification(title: string, body: string) {
    const failure = '桌面通知未能送出，請檢查瀏覽器與系統的通知設定；中央提醒仍會正常顯示。';
    try {
      this.desktop?.close();
      this.desktop = new Notification(title, {
        body, silent: true, tag: 'agenda-timer', icon: new URL('icon.svg', document.baseURI).href,
      });
      this.desktop.onclick = () => { window.focus(); this.desktop?.close(); };
      this.desktop.onerror = () => this.message(failure);
      return true;
    } catch { /* central reminder remains available */
      this.message(failure);
      return false;
    }
  }
  private async allowNotifications() {
    if (!this.canNotify) { this.message('此瀏覽器不支援靜音桌面通知，仍會顯示中央提醒。'); return false; }
    try {
      const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
      if (permission === 'granted') return true;
      this.message(permission === 'denied' ? '桌面通知權限已封鎖，請至瀏覽器網站設定允許通知。' : '尚未允許桌面通知，中央提醒仍會正常顯示。');
    } catch {
      this.message('無法取得桌面通知權限，請檢查瀏覽器的通知設定。');
    }
    return false;
  }
  async toggleNotifications() {
    if (this.notifications) this.notificationsEnabled = false;
    else {
      if (!await this.allowNotifications()) return;
      this.notificationsEnabled = true;
    }
    write(localStorage, 'notifications', this.notificationsEnabled); this.emit();
  }
  async testNotification() {
    if (!await this.allowNotifications()) return;
    if (this.showNotification(`${this.hall.name} · 靜音測試通知`, '這是靜音測試，議程計時會照常進行。')) {
      this.message('已送出靜音測試通知，請查看系統通知中心。');
    }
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
  private connect() {
    if (!this.code || this.socket?.readyState === WebSocket.OPEN || this.socket?.readyState === WebSocket.CONNECTING) return;
    clearTimeout(this.retry);
    const ws = new WebSocket(`${API.replace(/^http/, 'ws')}${this.boardPath}/connect`);
    this.socket = ws;
    ws.onopen = () => { this.retryCount = 0; this.lastPong = Date.now(); this.clockSynced = false; this.syncClock(); };
    ws.onmessage = event => {
      if (event.data === 'pong') { this.lastPong = Date.now(); return; }
      let data: ServerMessage;
      try { data = JSON.parse(event.data); } catch { return; }
      if (data.type === 'state') {
        if (!this.clockSynced) this.offset = data.serverNow - Date.now();
        let reminder: ReminderKind | undefined;
        for (const hall of data.board.halls) {
          const previous = this.engines.get(hall.id);
          const { timer, reminder: crossed } = mergeServerTimer(hall.timer, previous, Date.now() + this.offset);
          this.engines.set(hall.id, timer);
          if (hall.id === this.hallId) {
            if ((timer.status === 'finished' || previous && previous.generation !== timer.generation) && !this.popup?.preview) {
              this.popup = undefined; this.desktop?.close();
            }
            if (crossed && timer.status !== 'finished') reminder = crossed;
          }
        }
        this.board = data.board; this.peers = data.peers; this.connection = 'connected';
        if (!data.board.halls.some(h => h.id === this.hallId)) this.hallId = '';
        if (reminder) this.remind(reminder);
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
    if (this.pending || this.connection !== 'connected') return;
    if (!name.trim()) throw new Error('請輸入議程廳名稱');
    this.send({ type: 'addHall', id: crypto.randomUUID(), name, config: defaults });
  }
  selectNumber(raw: string) {
    const number = raw.normalize('NFKC').trim();
    if (!/^\d{1,3}$/.test(number) || Number(number) < 1) throw new Error('請輸入 1 到 999 的議程廳號碼');
    const name = `第${Number(number)}廳`;
    const hall = this.board?.halls.find(h => h.name === name);
    if (hall) this.selectHall(hall.id); else this.addHall(name);
  }
  private get boardPath() { return '/api/event'; }
  selectHall(id: string) {
    if (!this.board?.halls.some(h => h.id === id)) return;
    this.hallId = id; this.popup = undefined;
    const timer = this.engines.get(id); if (timer) advance(timer, this.now);
    write(sessionStorage, 'board', { code: this.code, hallId: id }); this.updateWake(); this.emit();
  }
  async report(day: string): Promise<DailyReport> {
    if (this.board) {
      const response = await fetch(`${API}${this.boardPath}/report?day=${encodeURIComponent(day)}`);
      const result = await response.json(); if (!response.ok) throw new Error(result.error || '無法取得紀錄'); return result;
    }
    return buildReport({ name: '我的議程紀錄', halls: [this.local] }, this.sessions, day, Date.now());
  }
}
export const store = new AgendaStore();
