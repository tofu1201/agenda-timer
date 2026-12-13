import type { Config, ReminderKind, TimerState } from './timer.ts';

export interface Hall { id: string; name: string; revision: number; timer: TimerState }
export interface Board { code: string; name: string; halls: Hall[]; createdAt: number; lastActivity: number }
export type EventKind = 'start' | 'pause' | 'resume' | 'reset' | 'finish' | ReminderKind;
export interface HistoryEvent { kind: EventKind; at: number; elapsedMs: number }
export interface Session {
  id: string; hallId: string; hallName: string; title: string; config: Config;
  startedAt: number; endedAt: number | null; status: 'running' | 'paused' | 'finished' | 'reset';
  events: HistoryEvent[];
}
export interface DailyReport {
  boardName: string; day: string; generatedAt: number;
  halls: { id: string; name: string; status: string }[];
  sessions: (Session & { dailyActiveMs: number })[];
}
export type Action = 'start' | 'pause' | 'reset' | 'configure' | 'delay' | 'finish';
export type ClientMessage =
  | { type: 'command'; id: string; hallId: string; revision: number; action: Action; config?: Config }
  | { type: 'addHall'; id: string; name: string; config: Config }
  | { type: 'sync'; clientTime: number };
export type ServerMessage =
  | { type: 'state'; board: Board; serverNow: number; peers: number }
  | { type: 'presence'; peers: number }
  | { type: 'clock'; clientTime: number; serverNow: number }
  | { type: 'ack'; id: string; hallId?: string }
  | { type: 'error'; message: string; id?: string };
