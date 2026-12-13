import { advance, kinds } from './timer.ts';
import type { ReminderKind, TimerState } from './timer.ts';

export function mergeServerTimer(incoming: TimerState, previous: TimerState | undefined, now: number): { timer: TimerState; reminder?: ReminderKind } {
  const timer = structuredClone(incoming);
  const delivered = previous?.generation === timer.generation ? previous.delivered : undefined;
  advance(timer, now);
  const crossed = delivered ? kinds.filter(kind => timer.delivered.includes(kind) && !delivered.includes(kind)) : [];
  if (delivered) timer.delivered = kinds.filter(kind => timer.delivered.includes(kind) || delivered.includes(kind));
  const reminder = timer.status === 'finished' ? undefined
    : timer.config.qaMinutes === 0 && crossed.includes('timeUp') ? 'timeUp' : crossed.at(-1);
  return { timer, reminder };
}
