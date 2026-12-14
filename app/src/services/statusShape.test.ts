import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shapePoints, statusShape } from './statusShape.ts';

test('every known status has its own shape; an unknown one is never the "ok" circle', () => {
  const shapes = ['ok', 'warning', 'danger', 'offline'].map(statusShape);
  assert.equal(new Set(shapes).size, 4);
  assert.notEqual(statusShape('whatever'), 'circle');
});
test('polygon shapes have points', () => {
  assert.ok(shapePoints('triangle').split(' ').length === 3);
  assert.ok(shapePoints('diamond').split(' ').length === 4);
});
