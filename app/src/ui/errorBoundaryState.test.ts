import test from 'node:test';
import assert from 'node:assert/strict';
import { BOUNDARY_START, boundaryFailed } from './errorBoundaryState.ts';

test('a failure turns the boundary to "failed" and is counted; the start state is clean', () => {
  assert.deepEqual(BOUNDARY_START, { failed: false, count: 0 });
  const a = boundaryFailed(BOUNDARY_START);
  assert.deepEqual(a, { failed: true, count: 1 });
  assert.equal(boundaryFailed(a).count, 2);
  assert.equal(BOUNDARY_START.failed, false, 'the start state is not changed');
});
