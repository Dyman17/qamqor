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

import { boundsCamera } from './camera.ts';
test('boundsCamera: the middle of the bounds, a zoom that fits the free area, null without a size or bounds', () => {
  const b = [51.59, 43.895, 51.605, 43.905] as const;
  const c = boundsCamera(b, { w: 400, h: 800 }, { top: 100, right: 72, bottom: 250, left: 0 })!;
  assert.ok(Math.abs(c.center[0] - 51.5975) < 1e-9 && Math.abs(c.center[1] - 43.9) < 1e-9);
  assert.ok(c.zoom > 13 && c.zoom < 17);
  const wide = boundsCamera(b, { w: 800, h: 800 }, { top: 0, right: 0, bottom: 0, left: 0 })!;
  assert.ok(wide.zoom > c.zoom, 'more room, closer');
  assert.equal(boundsCamera(null, { w: 400, h: 800 }, { top: 0, right: 0, bottom: 0, left: 0 }), null);
  assert.equal(boundsCamera(b, { w: 0, h: 800 }, { top: 0, right: 0, bottom: 0, left: 0 }), null);
});
