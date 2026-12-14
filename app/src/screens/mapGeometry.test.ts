import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildProjection, project, unprojectSafe } from './mapGeometry.ts';

const B = { minLat: 43.649, maxLat: 43.651, minLng: 51.155, maxLng: 51.159 };

test('normal area: a point survives the round trip', () => {
  const area = { w: 600, top: 60, h: 300 };
  const p = buildProjection(B, area, 36)!;
  assert.ok(p);
  const xy = project(p, 43.65, 51.157);
  const back = unprojectSafe(p, area, xy.x, xy.y)!;
  assert.ok(Math.abs(back.lat - 43.65) < 1e-9 && Math.abs(back.lng - 51.157) < 1e-9);
});

test('an area that is too small has no projection (the 640x280 case: nothing left above the sheet)', () => {
  assert.equal(buildProjection(B, { w: 640, top: 60, h: -20 }, 36), null);
  assert.equal(buildProjection(B, { w: 640, top: 60, h: 0 }, 36), null);
  assert.equal(buildProjection(B, { w: 640, top: 60, h: 100 }, 36), null); // 100 - 72 = 28 < 48
  assert.equal(buildProjection(B, { w: 80, top: 60, h: 300 }, 36), null);
  assert.ok(buildProjection(B, { w: 640, top: 60, h: 160 }, 36)); // 88 left: usable
});

test('non-finite input gives no projection and no coordinates', () => {
  assert.equal(buildProjection({ ...B, minLat: NaN }, { w: 600, top: 0, h: 300 }, 36), null);
  assert.equal(buildProjection(B, { w: Infinity, top: 0, h: 300 }, 36), null);
  const area = { w: 600, top: 0, h: 300 };
  const p = buildProjection(B, area, 36);
  assert.equal(unprojectSafe(p, area, NaN, 10), null);
  assert.equal(unprojectSafe(p, area, 10, Infinity), null);
  assert.equal(unprojectSafe(null, area, 10, 10), null);
});

test('a tap outside the drawn area (side strip, under the sheet, above the top bar) is rejected', () => {
  const area = { w: 600, top: 60, h: 160 };
  const p = buildProjection(B, area, 36)!;
  assert.equal(unprojectSafe(p, area, 300, 59), null);
  assert.equal(unprojectSafe(p, area, 300, 221), null);
  assert.equal(unprojectSafe(p, area, -1, 100), null);
  assert.equal(unprojectSafe(p, area, 601, 100), null);
  assert.ok(unprojectSafe(p, area, 300, 100));
});

test('a degenerate scale can never produce an out-of-range coordinate', () => {
  const area = { w: 600, top: 0, h: 300 };
  const p = buildProjection(B, area, 36)!;
  const bad = { ...p, k: 1e-9 }; // the old code clamped k to 1e-9 and divided by it
  assert.equal(unprojectSafe(bad, area, 100, 100), null);
});

test('a single-point or zero-span farm still projects', () => {
  const p = buildProjection({ minLat: 43.65, maxLat: 43.65, minLng: 51.157, maxLng: 51.157 }, { w: 400, top: 50, h: 300 }, 36);
  assert.ok(p);
});
