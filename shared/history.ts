import { WEEK, kinds, threshold, elapsed, snapshot } from './timer.ts';
import type { TimerState } from './timer.ts';
import type { Board, DailyReport, EventKind, Hall, Session } from './types.ts';

export function dayString(now = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
export function dayRange(day: string): [number, number] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('日期格式不正確');
  const begin = Date.parse(`${day}T00:00:00+08:00`);
  if (!Number.isFinite(begin) || dayString(begin) !== day) throw new Error('日期不存在');
  return [begin, begin + 86_400_000];
}
export function createSession(hall: Hall, now: number): Session {
  return { id: hall.timer.generation, hallId: hall.id, hallName: hall.name,
    title: hall.timer.config.title, config: { ...hall.timer.config }, startedAt: now,
    endedAt: null, status: 'running', events: [{ kind: 'start', at: now, elapsedMs: 0 }] };
}
export function record(session: Session, kind: EventKind, now: number, timer: TimerState) {
  session.events.push({ kind, at: now, elapsedMs: elapsed(timer, now) });
  if (kind === 'pause') session.status = 'paused';
  if (kind === 'resume') session.status = 'running';
  if (kind === 'reset') { session.status = 'reset'; session.endedAt = now; }
  if (kind === 'finish') { session.status = 'finished'; session.endedAt = now; }
}
export function recordCrossed(session: Session, before: TimerState, after: TimerState) {
  for (const kind of kinds.filter(k => !before.delivered.includes(k) && after.delivered.includes(k))) {
    const at = (before.startedAt ?? session.startedAt) + threshold(kind, before.config) - before.elapsedMs;
    session.events.push({ kind, at, elapsedMs: threshold(kind, before.config) });
  }
}
export function activeInRange(session: Session, from: number, to: number, now: number): number {
  let open: number | null = null;
  let total = 0;
  const add = (end: number) => { if (open !== null) total += Math.max(0, Math.min(end, to, now) - Math.max(open, from)); open = null; };
  for (const event of session.events) {
    if (event.kind === 'start' || event.kind === 'resume') open = event.at;
    if (event.kind === 'pause' || event.kind === 'reset' || event.kind === 'finish') add(event.at);
  }
  if (open !== null) add(session.endedAt ?? now);
  return total;
}
export function buildReport(board: Pick<Board, 'name' | 'halls'>, sessions: Session[], day: string, now: number): DailyReport {
  const [begin, end] = dayRange(day);
  if (end <= now - WEEK || begin > now) throw new Error('僅能匯出最近 7 天的紀錄');
  return { boardName: board.name, day, generatedAt: now,
    halls: board.halls.map(h => ({ id: h.id, name: h.name,
      status: h.timer.status === 'idle' && h.timer.delayed ? '延後開始'
        : snapshot(h.timer, now).overdue ? h.timer.status === 'paused' ? '超時暫停' : '超時中'
        : h.timer.status === 'running' ? '計時中' : h.timer.status === 'finished' ? '已結束' : '休息中' })),
    sessions: sessions.filter(s => s.startedAt >= now - WEEK && s.startedAt < end && (s.endedAt === null || s.endedAt >= begin))
      .sort((a, b) => a.startedAt - b.startedAt)
      .map(s => ({ ...s, dailyActiveMs: activeInRange(s, begin, end, now) })) };
}
