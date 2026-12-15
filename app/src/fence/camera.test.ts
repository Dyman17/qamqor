import test from 'node:test';
import assert from 'node:assert/strict';
import { fitCam, fromPx, panned, toPx, type Cam } from './camera.ts';

const cam: Cam = { center: [51.6, 43.9], zoom: 16, w: 360, h: 600 };

test('camera: the centre is the middle pixel and the round trip is exact', () => {
  const c = toPx(cam, cam.center);
  assert.ok(Math.abs(c.x - 180) < 1e-6 && Math.abs(c.y - 300) < 1e-6);
  const p = fromPx(cam, 77, 412)!;
  const back = toPx(cam, p);
  assert.ok(Math.abs(back.x - 77) < 1e-6 && Math.abs(back.y - 412) < 1e-6);
});

test('camera: east is right, north is up', () => {
  const e = toPx(cam, [51.601, 43.9]);
  const n = toPx(cam, [51.6, 43.901]);
  assert.ok(e.x > 180 && Math.abs(e.y - 300) < 1e-6);
  assert.ok(n.y < 300 && Math.abs(n.x - 180) < 1e-6);
});

test('camera: a drag moves the view against the finger', () => {
  const m = panned(cam, 50, 0);
  assert.ok(m.center[0] < cam.center[0]);
  const here = toPx(m, cam.center);
  assert.ok(Math.abs(here.x - 230) < 1e-6);
});

test('camera: fit holds every point inside the padding', () => {
  const pts: [number, number][] = [[51.59, 43.89], [51.61, 43.89], [51.61, 43.91], [51.59, 43.91]];
  const f = fitCam(pts, 360, 500, 40, [51, 43]);
  for (const p of pts) {
    const q = toPx(f, p);
    assert.ok(q.x >= 39 && q.x <= 321 && q.y >= 39 && q.y <= 461, JSON.stringify(q));
  }
});

test('camera: fit of nothing uses the fallback, of one point a close view', () => {
  assert.deepEqual(fitCam([], 360, 500, 40, [51, 43]).center, [51, 43]);
  const one = fitCam([[51.5, 43.5]], 360, 500, 40, [0, 0]);
  assert.deepEqual(one.center, [51.5, 43.5]);
  assert.ok(one.zoom >= 15);
});
