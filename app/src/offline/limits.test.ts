import test from 'node:test';
import assert from 'node:assert/strict';
import { areaPoints, countTiles, planPack, boundsOf, overrun, MAX_TILES, MAX_BYTES, type Bounds } from './limits.ts';
import { packUi, isOurs } from './packState.ts';

test('zoom 0 is one tile; zoom 1 over the whole world is four', () => {
  assert.equal(countTiles([-180, -85, 180, 85], 0, 0), 1);
  assert.equal(countTiles([-180, -85, 180, 85], 1, 1), 4);
  assert.equal(countTiles([-180, -85, 180, 85], 0, 2), 1 + 4 + 16);
});

test('a tiny box is one tile per zoom', () => {
  const b: Bounds = [51.6000, 43.9000, 51.6001, 43.9001];
  assert.equal(countTiles(b, 8, 10), 3);
});

test('the corners may come in any order', () => {
  const a = countTiles([51.5, 43.8, 51.7, 44.0], 8, 13);
  assert.equal(countTiles([51.7, 44.0, 51.5, 43.8], 8, 13), a);
  assert.equal(countTiles([51.7, 43.8, 51.5, 44.0], 8, 13), a);
});

test('each deeper zoom has about four times the tiles', () => {
  const b: Bounds = [51.5, 43.8, 51.7, 44.0];
  const z12 = countTiles(b, 12, 12), z13 = countTiles(b, 13, 13);
  assert.ok(z13 >= 3 * z12 && z13 <= 5 * z12, `${z12} -> ${z13}`);
});

test('edge zooms: 22 is allowed, 23, negative, fractions, reversed range and NaN are refused as Infinity', () => {
  assert.ok(Number.isFinite(countTiles([51.6, 43.9, 51.6001, 43.9001], 22, 22)));
  for (const [mn, mx] of [[0, 23], [-1, 3], [2.5, 4], [5, 4], [NaN, 4]]) assert.equal(countTiles([0, 0, 1, 1], mn, mx), Infinity);
  assert.equal(countTiles([NaN, 0, 1, 1], 1, 2), Infinity);
});

test('the poles do not break the count (latitude is clamped to the map)', () => {
  assert.ok(Number.isFinite(countTiles([0, -90, 10, 90], 3, 3)));
});

test('planPack keeps within 3000 tiles and picks the deepest zoom that fits', () => {
  const small: Bounds = [51.59, 43.89, 51.61, 43.91];
  const p = planPack(small);
  assert.equal(p.ok, true);
  if (p.ok) { assert.equal(p.maxZoom, 14); assert.ok(p.tiles <= MAX_TILES); }
  const medium: Bounds = [51.0, 43.5, 52.5, 44.5];
  const q = planPack(medium);
  assert.equal(q.ok, true);
  if (q.ok) {
    assert.ok(q.tiles <= MAX_TILES);
    assert.ok(q.maxZoom < 14);
    assert.ok(countTiles(medium, q.minZoom, q.maxZoom + 1) > MAX_TILES, 'one zoom deeper would not fit');
  }
});

test('an area too big even for the coarsest detail is refused, and a bad box is refused', () => {
  const huge: Bounds = [30, 30, 80, 60];
  const r = planPack(huge);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, 'tooBig');
  const bad = planPack([NaN, 0, 1, 1]);
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.equal(bad.reason, 'badBounds');
});

test('boundsOf: a margin around the points; one point becomes a small box; nothing is null', () => {
  assert.equal(boundsOf([]), null);
  const one = boundsOf([[51.6, 43.9]])!;
  assert.ok(one[0] < 51.6 && one[2] > 51.6 && one[1] < 43.9 && one[3] > 43.9);
  const two = boundsOf([[51, 43], [52, 44]], 0.1)!;
  assert.deepEqual(two.map((x) => Math.round(x * 1000) / 1000), [50.9, 42.9, 52.1, 44.1]);
});

test('overrun: exactly at a limit is allowed, one past is not', () => {
  assert.equal(overrun({ completedTileCount: MAX_TILES, completedResourceSize: MAX_BYTES }), null);
  assert.equal(overrun({ completedTileCount: MAX_TILES + 1, completedResourceSize: 0 }), 'tiles');
  assert.equal(overrun({ completedTileCount: 0, completedResourceSize: MAX_BYTES + 1 }), 'size');
});

const S = (x: Partial<Parameters<typeof packUi>[0] & object> = {}) => ({ state: 'active', percentage: 50, completedResourceCount: 5, requiredResourceCount: 10, completedResourceSize: 1000, completedTileCount: 4, ...x });
test('state mapping: only a complete, fully downloaded pack is ready', () => {
  assert.equal(packUi(S()), 'downloading');
  assert.equal(packUi(S({ state: 'complete', completedResourceCount: 10 })), 'ready');
  assert.equal(packUi(S({ state: 'complete', completedResourceCount: 9 })), 'downloading');
  assert.equal(packUi(S({ state: 'complete', requiredResourceCount: 0, completedResourceCount: 0 })), 'downloading');
  assert.equal(packUi(S({ state: 'inactive' })), 'paused');
  assert.equal(packUi(S(), { paused: true }), 'paused');
});
test('state mapping: an error, a missing status or an over-limit pack is never ready', () => {
  assert.equal(packUi(S({ state: 'complete', completedResourceCount: 10 }), { errored: true }), 'failed');
  assert.equal(packUi(null), 'failed');
  assert.equal(packUi(S({ state: 'complete', completedResourceCount: 10, completedTileCount: MAX_TILES + 1 })), 'tooLarge');
  assert.equal(packUi(S({ state: 'complete', completedResourceCount: 10, completedResourceSize: MAX_BYTES + 1 })), 'tooLarge');
});
test('isOurs only accepts packs this app made', () => {
  assert.equal(isOurs({ app: 'qamqor', name: 'x', createdAt: 'y' }), true);
  assert.equal(isOurs({}), false);
  assert.equal(isOurs(null), false);
});

test('areaPoints: an animal far from every pen (a garbage fix) does not stretch the area; without pens all animals count', () => {
  const pen = [[51.60, 43.90], [51.61, 43.90], [51.61, 43.91], [51.60, 43.91]] as const;
  const near: [number, number] = [51.62, 43.905];
  const garbage: [number, number] = [0, 0];
  const withPens = areaPoints([pen], [near, garbage]);
  assert.ok(withPens.some(([x]) => x === 51.62));
  assert.ok(!withPens.some(([x, y]) => x === 0 && y === 0));
  assert.equal(planPack(boundsOf(withPens)!).ok, true, 'the real farm area is saveable');
  assert.equal(planPack(boundsOf([...pen, garbage])!).ok, false, 'with the garbage fix it would be too big');
  assert.equal(areaPoints([], [near, garbage]).length, 2);
  assert.equal(areaPoints([pen], [[NaN, 1]]).length, 4);
});
