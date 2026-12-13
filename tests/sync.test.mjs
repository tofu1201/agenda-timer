import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialTimer, advance, finish, kinds, start, snapshot } from '../shared/timer.ts';
import { mergeServerTimer } from '../shared/sync.ts';

for (const [qaMinutes, expected] of [[0, 'timeUp'], [5, 'sessionEnd']]) {
  test(`server crossing the scheduled duration before the next client tick still displays ${expected}`, () => {
    const previous = initialTimer({ title: 'test', totalMinutes: 10, qaMinutes });
    start(previous, 1000);
    const end = 1000 + 10 * 60_000;
    advance(previous, end - 100);
    const server = structuredClone(previous);
    advance(server, end);

    const merged = mergeServerTimer(server, previous, end + 100);
    assert.equal(merged.reminder, expected);
    assert.equal(merged.timer.status, 'running');
    assert.deepEqual(merged.timer.delivered, [...kinds]);
    assert.equal(mergeServerTimer(server, merged.timer, end + 200).reminder, undefined);
  });
}

test('a scheduled reminder already displayed by the client is not displayed again', () => {
  const previous = initialTimer();
  start(previous, 0);
  assert.equal(advance(previous, 40 * 60_000), 'sessionEnd');
  const merged = mergeServerTimer(structuredClone(previous), previous, 40 * 60_000 + 100);
  assert.equal(merged.reminder, undefined);
  assert.deepEqual(merged.timer.delivered, [...kinds]);
});

test('joining an already finished session marks past reminders without displaying them', () => {
  const server = initialTimer();
  start(server, 0);
  advance(server, 40 * 60_000);
  finish(server, 43 * 60_000);
  const merged = mergeServerTimer(server, undefined, 43 * 60_000 + 100);
  assert.equal(merged.reminder, undefined);
  assert.equal(merged.timer.status, 'finished');
  assert.deepEqual(merged.timer.delivered, [...kinds]);
  assert.equal(snapshot(merged.timer, 60 * 60_000).overtimeMs, 3 * 60_000);
});

test('manual finish does not replay pending scheduled reminders', () => {
  const previous = initialTimer();
  start(previous, 0);
  advance(previous, 40 * 60_000 - 100);
  const server = structuredClone(previous);
  finish(server, 43 * 60_000);
  const merged = mergeServerTimer(server, previous, 43 * 60_000 + 100);
  assert.equal(merged.timer.status, 'finished');
  assert.equal(merged.reminder, undefined);
  assert.equal(snapshot(merged.timer, 60 * 60_000).elapsed, 43 * 60_000);
  assert.deepEqual(merged.timer.delivered, [...kinds]);
});

test('joining an overdue session preserves overtime without replaying past reminders', () => {
  const server = initialTimer();
  start(server, 1000);
  advance(server, 40 * 60_000 + 1000);
  const merged = mergeServerTimer(server, undefined, 42 * 60_000 + 1000);
  assert.equal(merged.reminder, undefined);
  assert.equal(merged.timer.status, 'running');
  assert.equal(snapshot(merged.timer, 42 * 60_000 + 1000).overtimeMs, 2 * 60_000);
  assert.deepEqual(merged.timer.delivered, [...kinds]);
});

test('joining a new generation consumes past thresholds without replaying an old popup', () => {
  const previous = initialTimer();
  const server = initialTimer();
  start(server, 0);
  const merged = mergeServerTimer(server, previous, 33 * 60_000);
  assert.equal(merged.reminder, undefined);
  assert.deepEqual(merged.timer.delivered, ['fiveMinutes', 'twoMinutes']);
  assert.equal(advance(merged.timer, 35 * 60_000), 'timeUp');
});
