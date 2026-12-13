import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialTimer, advance, delay, finish, start, pause, elapsed, normalize, reminderSchedule, restoreSessionStartedAt, snapshot, threshold, kinds, timeString, validTimer, WEEK } from '../shared/timer.ts';
import { buildReport, createSession, dayRange, dayString, record, recordCrossed, activeInRange } from '../shared/history.ts';

test('manual start and exact default 30/33/35/40 minute boundaries', () => {
  const t = initialTimer();
  assert.equal(advance(t, 9999999), undefined); assert.equal(elapsed(t, 9999999), 0);
  assert.deepEqual(kinds.map(k => threshold(k, t.config)), [1800000, 1980000, 2100000, 2400000]);
  start(t, 1000);
  for (const kind of kinds) {
    const due = 1000 + threshold(kind, t.config);
    assert.equal(advance(t, due - 1), undefined); assert.equal(advance(t, due), kind); assert.equal(advance(t, due), undefined);
  }
  assert.equal(t.status, 'running'); assert.equal(snapshot(t, 9999999).remaining, 0);
  assert.equal(snapshot(t, 2401000).overdue, true);
  assert.equal(snapshot(t, 2401000).overtimeMs, 0);
  assert.equal(advance(t, 9999999), undefined);
});
test('delayed ticks consume stale reminders and only display latest', () => {
  const t = initialTimer(); start(t, 0);
  assert.equal(advance(t, 2000000), 'twoMinutes'); assert.deepEqual(t.delivered, ['fiveMinutes', 'twoMinutes']);
  assert.equal(advance(t, 9000000), 'sessionEnd'); assert.equal(advance(t, 9000001), undefined);
});
test('pausing and resuming excludes the break and preserves reminders', () => {
  const t = initialTimer(); start(t, 1000); pause(t, 901000);
  assert.equal(elapsed(t, 99999999), 900000); start(t, 9000000);
  assert.equal(advance(t, 9899999), undefined); assert.equal(advance(t, 9900000), 'fiveMinutes');
});
test('reminder wall times from noon match the default 12:30, 12:33, 12:35 and 12:40 schedule', () => {
  const t = initialTimer();
  const first = Date.parse('2026-12-13T12:00:00+08:00');
  start(t, first);
  assert.deepEqual(reminderSchedule(t, first), [
    { kind: 'fiveMinutes', at: Date.parse('2026-12-13T12:30:00+08:00'), occurred: false },
    { kind: 'twoMinutes', at: Date.parse('2026-12-13T12:33:00+08:00'), occurred: false },
    { kind: 'timeUp', at: Date.parse('2026-12-13T12:35:00+08:00'), occurred: false },
    { kind: 'sessionEnd', at: Date.parse('2026-12-13T12:40:00+08:00'), occurred: false },
  ]);
});
test('paused reminder times are pending and resume moves future reminders by the break', () => {
  const t = initialTimer();
  const first = Date.parse('2026-12-13T12:00:00+08:00');
  start(t, first);
  pause(t, first + 10 * 60_000);
  assert.deepEqual(reminderSchedule(t, first + 15 * 60_000), kinds.map(kind => ({ kind, at: null, occurred: false })));
  start(t, first + 20 * 60_000);
  assert.deepEqual(reminderSchedule(t, first + 21 * 60_000), [
    { kind: 'fiveMinutes', at: first + 40 * 60_000, occurred: false },
    { kind: 'twoMinutes', at: first + 43 * 60_000, occurred: false },
    { kind: 'timeUp', at: first + 45 * 60_000, occurred: false },
    { kind: 'sessionEnd', at: first + 50 * 60_000, occurred: false },
  ]);
  assert.equal(t.sessionStartedAt, first);
});
test('running projections preserve existing state and known times even before delivery catches up', () => {
  const t = initialTimer();
  const first = Date.parse('2026-12-13T12:00:00+08:00');
  start(t, first);
  advance(t, first + 31 * 60_000);
  delete t.sessionStartedAt;
  const before = structuredClone(t);
  Object.freeze(t.config);
  Object.freeze(t.delivered);
  Object.freeze(t);
  assert.deepEqual(reminderSchedule(t, first + 31 * 60_000)[0], {
    kind: 'fiveMinutes', at: first + 30 * 60_000, occurred: true,
  });
  assert.deepEqual(reminderSchedule(t, first + 34 * 60_000), [
    { kind: 'fiveMinutes', at: first + 30 * 60_000, occurred: true },
    { kind: 'twoMinutes', at: first + 33 * 60_000, occurred: true },
    { kind: 'timeUp', at: first + 35 * 60_000, occurred: false },
    { kind: 'sessionEnd', at: first + 40 * 60_000, occurred: false },
  ]);
  assert.deepEqual(t, before);
});
test('reminders from previous running intervals do not acquire invented historical times', () => {
  const t = initialTimer();
  const first = Date.parse('2026-12-13T12:00:00+08:00');
  start(t, first);
  pause(t, first + 33 * 60_000);
  assert.deepEqual(reminderSchedule(t, first + 35 * 60_000), [
    { kind: 'fiveMinutes', at: null, occurred: true },
    { kind: 'twoMinutes', at: null, occurred: true },
    { kind: 'timeUp', at: null, occurred: false },
    { kind: 'sessionEnd', at: null, occurred: false },
  ]);
  start(t, first + 43 * 60_000);
  assert.deepEqual(reminderSchedule(t, first + 44 * 60_000), [
    { kind: 'fiveMinutes', at: null, occurred: true },
    { kind: 'twoMinutes', at: null, occurred: true },
    { kind: 'timeUp', at: first + 45 * 60_000, occurred: false },
    { kind: 'sessionEnd', at: first + 50 * 60_000, occurred: false },
  ]);
});
test('custom Q&A and no Q&A projections follow configured reminder thresholds', () => {
  const first = Date.parse('2026-12-13T12:00:00+08:00');
  for (const [totalMinutes, qaMinutes, minutes] of [[60, 10, [45, 48, 50, 60]], [30, 0, [25, 28, 30, 30]]]) {
    const t = initialTimer({ title: 'test', totalMinutes, qaMinutes });
    start(t, first);
    assert.deepEqual(reminderSchedule(t, first), kinds.map((kind, index) => ({
      kind, at: first + minutes[index] * 60_000, occurred: false,
    })));
  }
});
test('idle, delayed and finished projections leave state unchanged and provide no future wall times', () => {
  const t = initialTimer();
  const first = Date.parse('2026-12-13T12:00:00+08:00');
  const pending = kinds.map(kind => ({ kind, at: null, occurred: false }));
  const idle = structuredClone(t);
  assert.deepEqual(reminderSchedule(t, first), pending);
  assert.deepEqual(t, idle);
  delay(t);
  const delayed = structuredClone(t);
  assert.deepEqual(reminderSchedule(t, first + 60 * 60_000), pending);
  assert.deepEqual(t, delayed);
  start(t, first);
  finish(t, first + 35 * 60_000);
  const finished = structuredClone(t);
  assert.deepEqual(reminderSchedule(t, first + 60 * 60_000), [
    { kind: 'fiveMinutes', at: null, occurred: true },
    { kind: 'twoMinutes', at: null, occurred: true },
    { kind: 'timeUp', at: null, occurred: true },
    { kind: 'sessionEnd', at: null, occurred: false },
  ]);
  assert.deepEqual(t, finished);
});
test('Q&A starts at 35 minutes with five minutes remaining', () => {
  const t = initialTimer(); start(t, 0); advance(t, 2100000);
  assert.equal(snapshot(t, 2100000).qa, true); assert.equal(snapshot(t, 2100000).remaining, 300000);
  assert.equal(snapshot(t, 2100000).progress, 0);
});
test('no Q&A keeps the time-up sign and continues past the scheduled duration', () => {
  const t = initialTimer({ title: 'test', totalMinutes: 30, qaMinutes: 0 }); start(t, 0);
  assert.equal(advance(t, 1800000), 'timeUp'); assert.equal(t.status, 'running');
  assert.equal(advance(t, 1860000), undefined);
  assert.equal(snapshot(t, 1860000).overtimeMs, 60_000);
});
test('independent halls cannot change each other', () => {
  const a = initialTimer(), b = initialTimer(); start(a, 0);
  assert.equal(b.status, 'idle'); start(b, 60000); pause(a, 120000);
  assert.equal(b.status, 'running'); assert.equal(elapsed(b, 180000), 120000); assert.equal(elapsed(a, 180000), 120000);
});
test('idle, paused and finished halls are resting', () => {
  const t = initialTimer(); assert.equal(snapshot(t, 0).resting, true);
  start(t, 0); assert.equal(snapshot(t, 0).resting, false); pause(t, 1000); assert.equal(snapshot(t, 1000).resting, true);
  finish(t, 2000); assert.equal(snapshot(t, 2000).resting, true);
});
test('duplicate start and persisted state keep the same anchor', () => {
  const t = initialTimer(); start(t, 100); start(t, 200); assert.equal(elapsed(t, 1100), 1000);
  const restored = JSON.parse(JSON.stringify(t)); assert.equal(validTimer(restored), true); assert.equal(elapsed(restored, 2100), 2000);
  assert.equal(validTimer({ ...t, startedAt: null }), false); assert.equal(validTimer({ ...t, delivered: ['bad'] }), false);
});
test('the first start time survives pause, resume, persistence and completion', () => {
  const t = initialTimer();
  assert.equal(t.sessionStartedAt, null);
  const first = Date.parse('2026-12-13T12:00:00+08:00');
  start(t, first);
  assert.equal(t.sessionStartedAt, first);
  pause(t, first + 60_000);
  assert.equal(t.sessionStartedAt, first);
  start(t, first + 300_000);
  start(t, first + 301_000);
  assert.equal(t.startedAt, first + 300_000);
  assert.equal(t.sessionStartedAt, first);
  const restored = JSON.parse(JSON.stringify(t));
  assert.equal(validTimer(restored), true);
  assert.equal(restored.sessionStartedAt, first);
  advance(restored, first + 240_000 + 40 * 60_000);
  assert.equal(restored.status, 'running');
  finish(restored, first + 240_000 + 41 * 60_000);
  assert.equal(restored.status, 'finished');
  assert.equal(restored.startedAt, null);
  assert.equal(restored.sessionStartedAt, first);
  const next = initialTimer(restored.config);
  assert.equal(next.sessionStartedAt, null);
  assert.notEqual(next.generation, restored.generation);
  start(next, first + 50 * 60_000);
  assert.equal(next.sessionStartedAt, first + 50 * 60_000);
});
test('delaying a hall never starts its timer and resets clear the delay', () => {
  const t = initialTimer();
  delay(t);
  assert.equal(t.delayed, true);
  assert.equal(t.status, 'idle');
  assert.equal(t.sessionStartedAt, null);
  assert.equal(t.startedAt, null);
  assert.equal(elapsed(t, 99_999_999), 0);
  assert.equal(advance(t, 99_999_999), undefined);
  delay(t);
  assert.equal(t.delayed, false);
  delay(t);
  const restored = JSON.parse(JSON.stringify(t));
  assert.equal(validTimer(restored), true);
  assert.equal(restored.delayed, true);
  start(restored, 1000);
  assert.equal(restored.delayed, false);
  assert.equal(restored.sessionStartedAt, 1000);
  delay(restored);
  assert.equal(restored.delayed, false);
  assert.equal(initialTimer(t.config).delayed, false);
  assert.equal(validTimer({ ...t, delayed: 'yes' }), false);
});
test('overtime pauses and resumes without counting the break or repeating reminders', () => {
  const t = initialTimer();
  start(t, 1000);
  assert.equal(advance(t, 40 * 60_000 + 1000), 'sessionEnd');
  assert.equal(t.status, 'running');
  pause(t, 42 * 60_000 + 1000);
  assert.equal(snapshot(t, 60 * 60_000).overtimeMs, 2 * 60_000);
  assert.equal(snapshot(t, 60 * 60_000).overdue, true);
  start(t, 60 * 60_000 + 1000);
  assert.equal(snapshot(t, 61 * 60_000 + 1000).overtimeMs, 3 * 60_000);
  assert.equal(advance(t, 61 * 60_000 + 1000), undefined);
  assert.equal(t.sessionStartedAt, 1000);
  finish(t, 61 * 60_000 + 1000);
  assert.equal(t.status, 'finished');
  assert.equal(t.startedAt, null);
  assert.equal(snapshot(t, 99_999_999).elapsed, 43 * 60_000);
  assert.equal(snapshot(t, 99_999_999).overtimeMs, 3 * 60_000);
  assert.equal(snapshot(t, 99_999_999).overdue, false);
  assert.equal(snapshot(t, 99_999_999).next, undefined);
  start(t, 99_999_999);
  assert.equal(t.status, 'finished');
});
test('finishing an early or paused session freezes the actual elapsed time', () => {
  const idle = initialTimer();
  finish(idle, 1000);
  assert.equal(idle.status, 'idle');
  assert.equal(idle.sessionStartedAt, null);
  start(idle, 1000);
  pause(idle, 61_000);
  finish(idle, 600_000);
  assert.equal(idle.status, 'finished');
  assert.equal(elapsed(idle, 99_999_999), 60_000);
  assert.equal(idle.sessionStartedAt, 1000);
  assert.equal(snapshot(idle, 99_999_999).next, undefined);
  assert.equal(advance(idle, 99_999_999), undefined);
});
test('legacy sessions recover the original time from history rather than the resume anchor', () => {
  const t = initialTimer();
  start(t, 1000); pause(t, 10_000); start(t, 50_000);
  delete t.sessionStartedAt;
  assert.equal(restoreSessionStartedAt(t, 1000, 100_000), true);
  assert.equal(t.sessionStartedAt, 1000);
  assert.equal(t.startedAt, 50_000);
  assert.equal(t.elapsedMs, 9000);
  assert.equal(restoreSessionStartedAt(t, 2000, 100_000), false);
  assert.equal(t.sessionStartedAt, 1000);
});
test('legacy timers without history recover from the anchor and accumulated elapsed time', () => {
  const running = initialTimer();
  start(running, 1000); pause(running, 10_000); start(running, 50_000);
  delete running.sessionStartedAt;
  assert.equal(restoreSessionStartedAt(running, undefined, 100_000), true);
  assert.equal(running.sessionStartedAt, 41_000);
  pause(running, 60_000);
  delete running.sessionStartedAt;
  restoreSessionStartedAt(running, undefined, 60_000);
  assert.equal(running.sessionStartedAt, 41_000);
});
test('legacy local persistence is accepted and normalized while invalid start times are rejected', () => {
  const idle = initialTimer();
  delete idle.sessionStartedAt;
  assert.equal(validTimer(idle), true);
  assert.equal(idle.sessionStartedAt, null);
  start(idle, 1234);
  delete idle.sessionStartedAt;
  assert.equal(validTimer(idle), true);
  assert.equal(idle.sessionStartedAt, 1234);
  assert.equal(validTimer({ ...idle, sessionStartedAt: '12:00:00' }), false);
  assert.equal(validTimer({ ...idle, sessionStartedAt: NaN }), false);
});
test('invalid duration values are normalized and countdown never negative', () => {
  assert.deepEqual(normalize({ title: ' ', totalMinutes: -100, qaMinutes: 1000 }), { title: '本場議程', totalMinutes: 10, qaMinutes: 4 });
  assert.equal(timeString(299200), '05:00'); assert.equal(timeString(299000), '04:59'); assert.equal(timeString(-10), '00:00');
});
test('Taipei date handling and invalid dates', () => {
  assert.equal(dayString(Date.parse('2026-12-12T17:00:00Z')), '2026-12-13');
  assert.equal(dayRange('2026-12-13')[0], Date.parse('2026-12-12T16:00:00Z'));
  assert.throws(() => dayRange('2026-02-30')); assert.throws(() => dayRange('<script>'));
});
test('journal records reminder wall times correctly after a pause', () => {
  const hall = { id: 'a', name: 'A 廳', revision: 0, timer: initialTimer() };
  start(hall.timer, 1000); const s = createSession(hall, 1000);
  pause(hall.timer, 601000); record(s, 'pause', 601000, hall.timer);
  start(hall.timer, 901000); record(s, 'resume', 901000, hall.timer);
  const before = structuredClone(hall.timer); advance(hall.timer, 2401000); recordCrossed(s, before, hall.timer);
  assert.equal(s.events.find(e => e.kind === 'fiveMinutes').at, 2101000);
  assert.equal(activeInRange(s, 0, 9999999, 2401000), 2100000);
});
test('daily report clips midnight sessions and excludes pauses', () => {
  const begin = dayRange('2026-12-13')[0];
  const s = { id: '1', hallId: 'a', hallName: 'A 廳', title: '跨日', config: normalize(), startedAt: begin - 60000, endedAt: begin + 180000, status: 'finished', events: [
    { kind: 'start', at: begin - 60000, elapsedMs: 0 }, { kind: 'pause', at: begin + 60000, elapsedMs: 120000 },
    { kind: 'resume', at: begin + 120000, elapsedMs: 120000 }, { kind: 'finish', at: begin + 180000, elapsedMs: 180000 },
  ] };
  const report = buildReport({ name: '活動', halls: [] }, [s], '2026-12-13', begin + 240000);
  assert.equal(report.sessions[0].dailyActiveMs, 120000);
});
test('scheduled reminders keep history open until an actual finish and reports include overtime', () => {
  const first = dayRange('2026-12-13')[0] + 12 * 60 * 60_000;
  const hall = { id: 'a', name: 'A', revision: 0, timer: initialTimer() };
  start(hall.timer, first);
  const session = createSession(hall, first);
  const before = structuredClone(hall.timer);
  advance(hall.timer, first + 40 * 60_000);
  recordCrossed(session, before, hall.timer);
  assert.equal(session.endedAt, null);
  assert.equal(session.status, 'running');
  assert.equal(session.events.find(event => event.kind === 'sessionEnd').at, first + 40 * 60_000);
  const delayed = { id: 'b', name: 'B', revision: 0, timer: initialTimer() };
  delay(delayed.timer);
  const now = first + 43 * 60_000;
  const running = buildReport({ name: '活動', halls: [hall, delayed] }, [session], '2026-12-13', now);
  assert.equal(running.halls[0].status, '超時中');
  assert.equal(running.halls[1].status, '延後開始');
  assert.equal(running.sessions[0].dailyActiveMs, 43 * 60_000);
  pause(hall.timer, now); record(session, 'pause', now, hall.timer);
  assert.equal(buildReport({ name: '活動', halls: [hall] }, [session], '2026-12-13', now).halls[0].status, '超時暫停');
  finish(hall.timer, now + 5 * 60_000); record(session, 'finish', now + 5 * 60_000, hall.timer);
  assert.equal(session.endedAt, now + 5 * 60_000);
  assert.equal(session.status, 'finished');
  assert.equal(session.events.at(-1).kind, 'finish');
  assert.equal(session.events.at(-1).elapsedMs, 43 * 60_000);
  assert.equal(activeInRange(session, first, first + 60 * 60_000, first + 60 * 60_000), 43 * 60_000);
});
test('reset still closes the previous session as an interruption', () => {
  const hall = { id: 'a', name: 'A', revision: 0, timer: initialTimer() };
  start(hall.timer, 1000);
  const session = createSession(hall, 1000);
  record(session, 'reset', 61_000, hall.timer);
  assert.equal(session.endedAt, 61_000);
  assert.equal(session.status, 'reset');
  assert.equal(activeInRange(session, 0, 100_000, 100_000), 60_000);
});
test('reports enforce seven-day retention and exclude another day', () => {
  const now = Date.parse('2026-12-13T12:00:00+08:00');
  const hall = { id: 'a', name: 'A', revision: 0, timer: initialTimer() }; start(hall.timer, now - WEEK - 1);
  const old = createSession(hall, now - WEEK - 1);
  assert.equal(buildReport({ name: '活動', halls: [hall] }, [old], '2026-12-13', now).sessions.length, 0);
  assert.throws(() => buildReport({ name: '活動', halls: [] }, [], '2026-12-01', now));
});
