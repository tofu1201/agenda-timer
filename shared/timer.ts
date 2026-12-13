export type Config = { title: string; totalMinutes: number; qaMinutes: number };
export type Status = 'idle' | 'running' | 'paused' | 'finished';
export const kinds = ['fiveMinutes', 'twoMinutes', 'timeUp', 'sessionEnd'] as const;
export type ReminderKind = typeof kinds[number];
export type ReminderProjection = { kind: ReminderKind; at: number | null; occurred: boolean };
export const labels: Record<ReminderKind, string> = {
  fiveMinutes: '剩下 5 分鐘', twoMinutes: '剩下 2 分鐘', timeUp: '時間到', sessionEnd: '預定時間到',
};
export const defaults: Config = { title: '本場議程', totalMinutes: 40, qaMinutes: 5 };
export const WEEK = 7 * 24 * 60 * 60 * 1000;

export function normalize(input: Partial<Config> = {}): Config {
  const total = Number.isFinite(input.totalMinutes) ? Math.round(Number(input.totalMinutes)) : 40;
  const totalMinutes = Math.max(10, Math.min(240, total));
  const qa = Number.isFinite(input.qaMinutes) ? Math.round(Number(input.qaMinutes)) : 5;
  return { title: String(input.title ?? defaults.title).trim().slice(0, 80) || defaults.title,
    totalMinutes, qaMinutes: Math.max(0, Math.min(60, totalMinutes - 6, qa)) };
}
export function threshold(kind: ReminderKind, config: Config): number {
  const talk = (config.totalMinutes - config.qaMinutes) * 60_000;
  return kind === 'fiveMinutes' ? talk - 300_000 : kind === 'twoMinutes' ? talk - 120_000
    : kind === 'timeUp' ? talk : config.totalMinutes * 60_000;
}
export function timeString(ms: number): string {
  const seconds = Math.max(0, Math.ceil((ms - 0.001) / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}
export interface TimerState {
  config: Config; status: Status; elapsedMs: number; startedAt: number | null;
  sessionStartedAt: number | null;
  delayed?: boolean;
  generation: string; delivered: ReminderKind[];
}
export function initialTimer(config: Config = defaults): TimerState {
  return { config: normalize(config), status: 'idle', elapsedMs: 0, startedAt: null, sessionStartedAt: null, delayed: false,
    generation: crypto.randomUUID(), delivered: [] };
}
export function restoreSessionStartedAt(timer: TimerState, recordedStartedAt?: number, fallbackTime = Date.now()): boolean {
  if (timer.sessionStartedAt !== undefined) return false;
  timer.sessionStartedAt = timer.status === 'idle' ? null
    : Number.isFinite(recordedStartedAt) ? recordedStartedAt!
    : (timer.startedAt ?? fallbackTime) - timer.elapsedMs;
  return true;
}
export function validTimer(input: unknown): input is TimerState {
  if (!input || typeof input !== 'object') return false;
  const t = input as TimerState;
  const valid = ['idle', 'running', 'paused', 'finished'].includes(t.status)
    && typeof t.generation === 'string' && t.generation.length < 100
    && t.config != null && typeof t.config.title === 'string'
    && Number.isFinite(t.config.totalMinutes) && Number.isFinite(t.config.qaMinutes)
    && Number.isFinite(t.elapsedMs) && t.elapsedMs >= 0
    && (t.startedAt === null || Number.isFinite(t.startedAt))
    && (t.sessionStartedAt === undefined || t.sessionStartedAt === null || Number.isFinite(t.sessionStartedAt))
    && (t.delayed === undefined || typeof t.delayed === 'boolean')
    && (t.status !== 'running' || typeof t.startedAt === 'number')
    && Array.isArray(t.delivered) && t.delivered.every(k => kinds.includes(k));
  if (valid) restoreSessionStartedAt(t);
  return valid;
}
export function elapsed(timer: TimerState, now: number): number {
  return timer.elapsedMs + (timer.status === 'running' && timer.startedAt !== null ? Math.max(0, now - timer.startedAt) : 0);
}
export function reminderSchedule(timer: TimerState, now: number): ReminderProjection[] {
  const passed = elapsed(timer, now);
  return kinds.map(kind => {
    const due = threshold(kind, timer.config);
    const occurred = timer.delivered.includes(kind) || passed >= due;
    const at = timer.status === 'running' && timer.startedAt !== null && due > timer.elapsedMs
      ? timer.startedAt + due - timer.elapsedMs : null;
    return { kind, at, occurred };
  });
}
export function snapshot(timer: TimerState, now: number) {
  const passed = elapsed(timer, now);
  const talk = (timer.config.totalMinutes - timer.config.qaMinutes) * 60_000;
  const qa = timer.config.qaMinutes > 0 && passed >= talk;
  const remaining = Math.max(0, (qa ? timer.config.totalMinutes * 60_000 : talk) - passed);
  const duration = qa ? timer.config.qaMinutes * 60_000 : talk;
  const active = timer.status === 'running' || timer.status === 'paused';
  return { elapsed: passed, qa, remaining, progress: Math.min(1, 1 - remaining / duration),
    active, overdue: active && passed >= timer.config.totalMinutes * 60_000,
    overtimeMs: Math.max(0, passed - timer.config.totalMinutes * 60_000),
    next: timer.status === 'finished' ? undefined : kinds.find(k => !timer.delivered.includes(k)),
    resting: timer.status !== 'running' };
}
/** Timestamps come from the server for a shared hall; only that hall changes. */
export function advance(timer: TimerState, now: number): ReminderKind | undefined {
  if (timer.status !== 'running') return;
  const passed = elapsed(timer, now);
  const crossed = kinds.filter(k => !timer.delivered.includes(k) && passed >= threshold(k, timer.config));
  timer.delivered.push(...crossed);
  return timer.config.qaMinutes === 0 && crossed.includes('timeUp') ? 'timeUp' : crossed.at(-1);
}
export function delay(timer: TimerState) {
  if (timer.status === 'idle') timer.delayed = !timer.delayed;
}
export function start(timer: TimerState, now: number) {
  if (timer.status !== 'idle' && timer.status !== 'paused') return;
  if (timer.status === 'idle') timer.sessionStartedAt = now;
  timer.delayed = false;
  timer.startedAt = now; timer.status = 'running';
}
export function pause(timer: TimerState, now: number) {
  advance(timer, now);
  if (timer.status !== 'running') return;
  timer.elapsedMs = elapsed(timer, now); timer.startedAt = null; timer.status = 'paused';
}
export function finish(timer: TimerState, now: number) {
  if (timer.status !== 'running' && timer.status !== 'paused') return;
  advance(timer, now);
  timer.elapsedMs = elapsed(timer, now); timer.startedAt = null; timer.status = 'finished';
}
