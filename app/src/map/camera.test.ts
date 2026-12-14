import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clampZoom, fitPadding, shouldFit } from './camera.ts';

test('the fit padding keeps the herd out of the top bar, the sheet and the insets', () => {
  assert.deepEqual(fitPadding({ top: 80, right: 0, bottom: 204, left: 10 }), { top: 104, right: 24, bottom: 228, left: 34 });
  assert.deepEqual(fitPadding({ top: NaN, right: -5, bottom: Infinity, left: 0 }), { top: 24, right: 24, bottom: 24, left: 24 });
});
test('first fit: once per scope, only with data, never after the user moved the map', () => {
  assert.equal(shouldFit({ fittedScope: null, userMoved: false }, 's1', false), false);
  assert.equal(shouldFit({ fittedScope: null, userMoved: false }, 's1', true), true);
  assert.equal(shouldFit({ fittedScope: 's1', userMoved: false }, 's1', true), false, 'a refresh does not refit');
  assert.equal(shouldFit({ fittedScope: 's1', userMoved: false }, 's2', true), true, 'another farm fits again');
  assert.equal(shouldFit({ fittedScope: null, userMoved: true }, 's1', true), false, 'the user already moved the map');
});
test('zoom is clamped', () => {
  assert.equal(clampZoom(99), 18);
  assert.equal(clampZoom(-1), 3);
});
