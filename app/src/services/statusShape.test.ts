import assert from 'node:assert/strict';
import { test } from 'node:test';
import { statusShape } from './statusShape.ts';

test('every known status has its own shape; an unknown one is never the "ok" circle', () => {
  const shapes = ['ok', 'warning', 'danger', 'offline'].map(statusShape);
  assert.equal(new Set(shapes).size, 4);
  assert.notEqual(statusShape('whatever'), 'circle');
});
test('no connection is a ring, the animal outside the pen a triangle', () => {
  assert.equal(statusShape('offline'), 'ring');
  assert.equal(statusShape('danger'), 'triangle');
});
