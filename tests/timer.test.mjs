import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialTimer, advance, start, pause, elapsed, normalize, snapshot, threshold, kinds, timeString, validTimer, WEEK } from '../shared/timer.ts';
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
  assert.equal(t.status, 'finished'); assert.equal(snapshot(t, 9999999).remaining, 0);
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
test('Q&A starts at 35 minutes with five minutes remaining', () => {
  const t = initialTimer(); start(t, 0); advance(t, 2100000);
  assert.equal(snapshot(t, 2100000).qa, true); assert.equal(snapshot(t, 2100000).remaining, 300000);
  assert.equal(snapshot(t, 2100000).progress, 0);
});
test('no Q&A keeps the time-up sign when the session ends', () => {
  const t = initialTimer({ title: 'test', totalMinutes: 30, qaMinutes: 0 }); start(t, 0);
  assert.equal(advance(t, 1800000), 'timeUp'); assert.equal(t.status, 'finished');
});
test('independent halls cannot change each other', () => {
  const a = initialTimer(), b = initialTimer(); start(a, 0);
  assert.equal(b.status, 'idle'); start(b, 60000); pause(a, 120000);
  assert.equal(b.status, 'running'); assert.equal(elapsed(b, 180000), 120000); assert.equal(elapsed(a, 180000), 120000);
});
test('idle, paused and finished halls are resting', () => {
  const t = initialTimer(); assert.equal(snapshot(t, 0).resting, true);
  start(t, 0); assert.equal(snapshot(t, 0).resting, false); pause(t, 1000); assert.equal(snapshot(t, 1000).resting, true);
});
test('duplicate start and persisted state keep the same anchor', () => {
  const t = initialTimer(); start(t, 100); start(t, 200); assert.equal(elapsed(t, 1100), 1000);
  const restored = JSON.parse(JSON.stringify(t)); assert.equal(validTimer(restored), true); assert.equal(elapsed(restored, 2100), 2000);
  assert.equal(validTimer({ ...t, startedAt: null }), false); assert.equal(validTimer({ ...t, delivered: ['bad'] }), false);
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
    { kind: 'resume', at: begin + 120000, elapsedMs: 120000 }, { kind: 'sessionEnd', at: begin + 180000, elapsedMs: 180000 },
  ] };
  const report = buildReport({ name: '活動', halls: [] }, [s], '2026-12-13', begin + 240000);
  assert.equal(report.sessions[0].dailyActiveMs, 120000);
});
test('reports enforce seven-day retention and exclude another day', () => {
  const now = Date.parse('2026-12-13T12:00:00+08:00');
  const hall = { id: 'a', name: 'A', revision: 0, timer: initialTimer() }; start(hall.timer, now - WEEK - 1);
  const old = createSession(hall, now - WEEK - 1);
  assert.equal(buildReport({ name: '活動', halls: [hall] }, [old], '2026-12-13', now).sessions.length, 0);
  assert.throws(() => buildReport({ name: '活動', halls: [] }, [], '2026-12-01', now));
});
