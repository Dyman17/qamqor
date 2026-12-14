import test from 'node:test';
import assert from 'node:assert/strict';
import { acceptLiveEvent, commitLivePosition, decideLiveEvent, laterLastSeenAt, type LiveShown } from './live-order.ts';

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

test('positionAt: a low-accuracy / pulse-only event (positionAt null) never moves the position nor the shown time', () => {
  const shown: LiveShown = { lastSeenAt: T(10), positionSource: 'GPS' };
  const lowAcc = { lastSeenAt: T(40), positionAt: null, lastHeartRateAt: T(40) };
  assert.deepEqual(decideLiveEvent(shown, lowAcc), { position: false, pulse: true, meta: true });
  commitLivePosition(shown, lowAcc);
  assert.equal(shown.lastSeenAt, T(10));
  // a genuine fix between the position time and that contact time is NOT discarded (it was, when lastSeenAt followed the contact)
  const fix = { lastSeenAt: T(25), positionAt: T(25), lastHeartRateAt: null };
  assert.equal(decideLiveEvent(shown, fix).position, true);
  commitLivePosition(shown, fix);
  assert.equal(shown.lastSeenAt, T(25));
  assert.equal(decideLiveEvent(shown, { lastSeenAt: T(20), positionAt: T(20) }).position, false);
  assert.equal(decideLiveEvent(shown, { lastSeenAt: T(25), positionAt: T(25) }).position, true); // equal = a repeat, harmless
});

test('positionAt: the pulse is ordered by lastHeartRateAt, independently of the position', () => {
  const shown: LiveShown = { lastSeenAt: T(30), positionAt: T(30), lastHeartRateAt: T(50) };
  const old = decideLiveEvent(shown, { lastSeenAt: T(60), positionAt: T(20), lastHeartRateAt: T(45) });
  assert.deepEqual(old, { position: false, pulse: false, meta: false });
  assert.equal(decideLiveEvent(shown, { lastSeenAt: T(60), positionAt: null, lastHeartRateAt: T(55) }).pulse, true);
});

test('positionAt: operator moves are ordered among themselves by their own time, GPS positions among themselves', () => {
  const shown: LiveShown = { lastSeenAt: T(100), positionSource: 'GPS', positionAt: T(100) };
  const m1 = { lastSeenAt: T(5), positionAt: T(110), positionSource: 'MANUAL', controlMode: 'GPS_MANUAL' };
  assert.equal(decideLiveEvent(shown, m1).position, true); // not blocked by the GPS clock, even if the ping time is old
  commitLivePosition(shown, m1);
  shown.positionSource = 'MANUAL';
  assert.equal(shown.positionAt, T(100)); // the GPS clock is kept
  assert.equal(shown.operatorAt, T(110));
  // an older operator move arriving late is dropped (GPS_MANUAL events no longer bypass ordering)
  assert.equal(decideLiveEvent(shown, { lastSeenAt: T(200), positionAt: T(105), positionSource: 'MANUAL', controlMode: 'GPS_MANUAL' }).position, false);
  assert.equal(decideLiveEvent(shown, { lastSeenAt: T(200), positionAt: T(120), positionSource: 'MANUAL', controlMode: 'GPS_MANUAL' }).position, true);
  // after the operator leaves, a real fix is compared with the last real one, not with the operator's time
  shown.positionSource = 'GPS';
  assert.equal(decideLiveEvent(shown, { lastSeenAt: T(104), positionAt: T(104), positionSource: 'GPS', controlMode: 'AUTO' }).position, true);
  assert.equal(decideLiveEvent(shown, { lastSeenAt: T(90), positionAt: T(90), positionSource: 'GPS', controlMode: 'AUTO' }).position, false);
});

test('an operator animal loaded from the REST snapshot: its lastSeenAt is the operator move time', () => {
  const shown: LiveShown = { lastSeenAt: T(50), positionSource: 'MANUAL' };
  const op = (s: number) => ({ lastSeenAt: T(s + 100), positionAt: T(s), positionSource: 'MANUAL', controlMode: 'GPS_MANUAL' });
  assert.equal(decideLiveEvent(shown, op(40)).position, false);
  assert.equal(decideLiveEvent(shown, op(60)).position, true);
});

test('an event from an older server (no positionAt) keeps the old behaviour', () => {
  const shown: LiveShown = { lastSeenAt: T(30) };
  assert.deepEqual(decideLiveEvent(shown, { lastSeenAt: T(10) }), { position: false, pulse: false, meta: false });
  assert.deepEqual(decideLiveEvent(shown, { lastSeenAt: T(31) }), { position: true, pulse: true, meta: true });
  assert.equal(decideLiveEvent(shown, { lastSeenAt: T(5), positionSource: 'MANUAL' }).position, true);
  commitLivePosition(shown, { lastSeenAt: T(31) });
  assert.equal(shown.lastSeenAt, T(31));
  commitLivePosition(shown, { lastSeenAt: T(5), positionSource: 'MANUAL' });
  assert.equal(shown.lastSeenAt, T(31));
});
