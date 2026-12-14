import assert from 'node:assert/strict';
import { test } from 'node:test';
import { positionConfidence } from './confidence.ts';

const NOW = Date.parse('2026-12-15T12:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60000).toISOString();
test('fresh inside the window, stale after it, with the same 10 minute rule as the headline', () => {
  assert.equal(positionConfidence({ collarId: 'c', lastSeenAt: ago(5) }, NOW), 'fresh');
  assert.equal(positionConfidence({ collarId: 'c', lastSeenAt: ago(11) }, NOW), 'stale');
});
test('a collar told to report rarely gets 2x its interval', () => {
  assert.equal(positionConfidence({ collarId: 'c', lastSeenAt: ago(30), expectedIntervalSec: 1800 }, NOW), 'fresh');
});
test('no collar or never seen: unconfirmed', () => {
  assert.equal(positionConfidence({ collarId: null, lastSeenAt: ago(1) }, NOW), 'unconfirmed');
  assert.equal(positionConfidence({ collarId: 'c', lastSeenAt: null }, NOW), 'unconfirmed');
  assert.equal(positionConfidence({ collarId: 'c', lastSeenAt: 'garbage' }, NOW), 'unconfirmed');
});
