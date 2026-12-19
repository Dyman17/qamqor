import test from 'node:test';
import assert from 'node:assert/strict';
import { BOUNDARY_START, boundaryFailed, recordFailure, REPEAT_WINDOW_MS } from './errorBoundaryState.ts';

test('a failure turns the boundary to "failed"; the start state is clean and not changed', () => {
  assert.deepEqual(BOUNDARY_START, { failed: false });
  assert.deepEqual(boundaryFailed(BOUNDARY_START), { failed: true });
  assert.equal(BOUNDARY_START.failed, false);
});

test('the 2nd failure within the window is a repeat; a late one or the first is not', () => {
  const a = recordFailure([], 1000);
  assert.equal(a.repeated, false);
  const b = recordFailure(a.times, 1000 + 5000);
  assert.equal(b.repeated, true);
  const c = recordFailure(b.times, 1000 + 5000 + REPEAT_WINDOW_MS + 1);
  assert.equal(c.repeated, false, 'the old ones are out of the window');
  assert.deepEqual(c.times, [1000 + 5000 + REPEAT_WINDOW_MS + 1]);
});
