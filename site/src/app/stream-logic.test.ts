import test from 'node:test';
import assert from 'node:assert/strict';
import { connectionHealthy, wakeDecision, type WakeState } from './stream-logic.ts';

const NOW = 1_000_000;
const base: WakeState = { dead: false, blockedUntil: 0, lastWakeAt: 0, running: false, lastByteAt: 0 };

test('a dead stream (fatal 401) ignores wake-ups', () => assert.equal(wakeDecision({ ...base, dead: true }, NOW), 'ignore'));
test('pageshow and visibilitychange together cause one action', () => assert.equal(wakeDecision({ ...base, lastWakeAt: NOW - 300 }, NOW), 'ignore'));
test('a 429/403 backoff is respected: refetch only', () => assert.equal(wakeDecision({ ...base, blockedUntil: NOW + 30000 }, NOW), 'refetch'));
test('an expired backoff no longer blocks', () => assert.equal(wakeDecision({ ...base, blockedUntil: NOW - 1 }, NOW), 'reconnect'));
test('a running stream with recent bytes is not aborted', () => assert.equal(wakeDecision({ ...base, running: true, lastByteAt: NOW - 5000 }, NOW), 'refetch'));
test('a running stream that went quiet is reconnected', () => assert.equal(wakeDecision({ ...base, running: true, lastByteAt: NOW - 25000 }, NOW), 'reconnect'));
test('a running connection that never got a byte is reconnected', () => assert.equal(wakeDecision({ ...base, running: true }, NOW), 'reconnect'));
test('a stopped stream is reconnected', () => assert.equal(wakeDecision(base, NOW), 'reconnect'));

test('bytes or 30 s of life make a connection healthy', () => {
  assert.equal(connectionHealthy(true, 100), true);
  assert.equal(connectionHealthy(false, 31000), true);
  assert.equal(connectionHealthy(false, 2000), false);
});
