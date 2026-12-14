import test from 'node:test';
import assert from 'node:assert/strict';
import { acceptLiveEvent, laterLastSeenAt } from './live-order.ts';

const T = (s: number) => new Date(Date.UTC(2026, 11, 14, 12, 0, s)).toISOString();

test('an event older than what is shown is dropped, equal or newer is applied', () => {
  assert.equal(acceptLiveEvent(T(30), { lastSeenAt: T(10) }), false);
  assert.equal(acceptLiveEvent(T(30), { lastSeenAt: T(30) }), true);
  assert.equal(acceptLiveEvent(T(30), { lastSeenAt: T(31) }), true);
});

test('nothing shown yet, or an unreadable time: the event is applied', () => {
  assert.equal(acceptLiveEvent(null, { lastSeenAt: T(1) }), true);
  assert.equal(acceptLiveEvent(undefined, { lastSeenAt: T(1) }), true);
  assert.equal(acceptLiveEvent(T(30), { lastSeenAt: null }), true);
  assert.equal(acceptLiveEvent('garbage', { lastSeenAt: T(1) }), true);
  assert.equal(acceptLiveEvent(T(30), { lastSeenAt: 'garbage' }), true);
});

test('an operator GPS_MANUAL move is never blocked, even if its ping time is older than the shown one', () => {
  assert.equal(acceptLiveEvent(T(30), { lastSeenAt: T(5), positionSource: 'MANUAL' }), true);
  assert.equal(acceptLiveEvent(T(30), { lastSeenAt: T(5), controlMode: 'GPS_MANUAL' }), true);
  assert.equal(acceptLiveEvent(T(30), { lastSeenAt: T(5), positionSource: 'GPS', controlMode: 'AUTO' }), false);
});

test('laterLastSeenAt never moves the shown time backwards', () => {
  assert.equal(laterLastSeenAt(T(30), T(5)), T(30));
  assert.equal(laterLastSeenAt(T(30), T(40)), T(40));
  assert.equal(laterLastSeenAt(null, T(5)), T(5));
  assert.equal(laterLastSeenAt(T(30), undefined), T(30));
  assert.equal(laterLastSeenAt(undefined, undefined), null);
});
