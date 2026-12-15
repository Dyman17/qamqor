import test from 'node:test';
import assert from 'node:assert/strict';
import { decideStart, overlapShare, type PackLike } from './refresh.ts';
import type { Bounds } from './limits.ts';

const A: Bounds = [51.5, 43.8, 51.7, 44.0];
const P = (id: string, bounds: Bounds, ready = true): PackLike => ({ id, bounds, ready });

test('no packs: save', () => assert.deepEqual(decideStart(A, []), { kind: 'save' }));
test('the same area ready: update, replacing that pack', () => assert.deepEqual(decideStart(A, [P('p1', A)]), { kind: 'update', replace: ['p1'] }));
test('a slightly moved box (animals moved) is still the same area', () => assert.deepEqual(decideStart(A, [P('p1', [51.51, 43.81, 51.71, 44.01])]), { kind: 'update', replace: ['p1'] }));
test('another place is a new save', () => assert.deepEqual(decideStart(A, [P('p1', [60, 50, 60.2, 50.2])]), { kind: 'save' }));
test('a pack that is not ready never counts (paused, failed, half downloaded)', () => assert.deepEqual(decideStart(A, [P('p1', A, false)]), { kind: 'save' }));
test('two ready copies are both replaced', () => assert.deepEqual(decideStart(A, [P('p1', A), P('p2', A), P('p3', A, false)]), { kind: 'update', replace: ['p1', 'p2'] }));
test('overlap share: identical 1, disjoint 0, half-shifted about a third, corners in any order', () => {
  assert.equal(overlapShare(A, A), 1);
  assert.equal(overlapShare(A, [70, 10, 71, 11]), 0);
  assert.ok(Math.abs(overlapShare(A, [51.6, 43.8, 51.8, 44.0]) - 1 / 3) < 1e-9);
  assert.equal(overlapShare(A, [51.7, 44.0, 51.5, 43.8]), 1);
  assert.equal(overlapShare(A, [51.7, 43.8, 51.8, 44.0]), 0, 'touching edges are no overlap');
});
