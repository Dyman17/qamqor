import assert from 'node:assert/strict';
import { test } from 'node:test';
import { animalsToGeoJSON, CLUSTER_ABOVE, farOutsiders, fencesToGeoJSON, herdBounds, metresBetween, iconName, isLngLat, nearestFeature, shouldCluster } from './geojson.ts';
import type { MapAnimal, MapFence } from './types.ts';

const an = (id: string, lat: number | null, lng: number | null, over: Partial<MapAnimal> = {}): MapAnimal => ({ id, label: id, status: 'ok', lat, lng, confidence: 'fresh', a11y: id, ...over });

test('points are [longitude, latitude], not [lat, lng]', () => {
  const { collection } = animalsToGeoJSON([an('a', 43.65, 51.157)]);
  assert.deepEqual(collection.features[0].geometry.coordinates, [51.157, 43.65]);
});
test('a bad record is skipped and counted, never drawn at 0,0', () => {
  const r = animalsToGeoJSON([an('ok', 43.6, 51.1), an('nan', NaN, 51), an('inf', 43, Infinity), an('lat', 91, 10), an('lng', 10, 181), an('none', null, null), an('half', 43.6, null)]);
  assert.equal(r.collection.features.length, 1);
  assert.equal(r.skipped, 4);
  assert.equal(r.unlocated, 2, 'no position yet is not an error');
  assert.ok(!r.collection.features.some((f) => f.geometry.coordinates[0] === 0 && f.geometry.coordinates[1] === 0));
});
test('a real 0,0 on purpose is valid (the range check, not a zero check)', () => assert.equal(isLngLat(0, 0), true));
test('status shape, uncertainty and the outside flag are properties', () => {
  const { collection } = animalsToGeoJSON([an('d', 1, 1, { status: 'danger', confidence: 'stale' }), an('o', 1, 2)]);
  const [d, o] = collection.features;
  assert.equal(d.properties.out, 1);
  assert.equal(d.properties.uncertain, 1);
  assert.equal(d.properties.icon, iconName('danger'));
  assert.equal(o.properties.out, 0);
  assert.equal(o.properties.uncertain, 0);
  assert.notEqual(d.properties.icon, o.properties.icon);
});
const fence = (id: string, pts: [number, number][]): MapFence => ({ id, label: id, ring: pts.map(([lat, lng]) => ({ lat, lng })) });
test('a fence ring is closed, [lng, lat], and needs 3 distinct corners', () => {
  const r = fencesToGeoJSON([fence('f', [[1, 2], [1, 3], [2, 3]])]);
  const ring = r.collection.features[0].geometry.coordinates[0];
  assert.deepEqual(ring[0], [2, 1]);
  assert.deepEqual(ring[ring.length - 1], ring[0]);
  assert.equal(ring.length, 4);
});
test('an already closed ring is not closed twice', () => {
  const ring = fencesToGeoJSON([fence('f', [[1, 2], [1, 3], [2, 3], [1, 2]])]).collection.features[0].geometry.coordinates[0];
  assert.equal(ring.length, 4);
});
test('a fence with a bad vertex or too few corners is skipped as a whole', () => {
  const r = fencesToGeoJSON([fence('nan', [[1, 2], [NaN, 3], [2, 3]]), fence('two', [[1, 2], [1, 3]]), fence('line', [[1, 2], [1, 2], [1, 2]]), fence('ok', [[1, 2], [1, 3], [2, 3]])]);
  assert.equal(r.collection.features.length, 1);
  assert.equal(r.skipped, 3);
});
test('bounds cover animals and fences; one animal gets a sane minimum view; nothing gives null', () => {
  const a = animalsToGeoJSON([an('a', 43.65, 51.157)]).collection;
  const f = fencesToGeoJSON([fence('f', [[43.6, 51.1], [43.6, 51.2], [43.7, 51.2]])]).collection;
  const b = herdBounds(a, f)!;
  assert.deepEqual(b, [51.1, 43.6, 51.2, 43.7]);
  const one = herdBounds(a, { type: 'FeatureCollection', features: [] })!;
  assert.ok(one[2] - one[0] >= 0.004 && one[3] - one[1] >= 0.004);
  assert.equal(herdBounds({ type: 'FeatureCollection', features: [] }, { type: 'FeatureCollection', features: [] }), null);
});
test('first fit: pens, every out-of-zone animal within 3 km, in-zone animals near the pens; a far in-zone wanderer is left out', () => {
  const f = fencesToGeoJSON([fence('f', [[43.8985, 51.599], [43.8985, 51.6016], [43.904, 51.6016], [43.904, 51.599]])]).collection;
  const inside = an('in', 43.900, 51.600);
  const farInZone = an('wander', 43.93, 51.65); // ok, about 5 km away
  const escaped = an('esc', 43.912, 51.615, { status: 'danger' }); // about 1.2 km away, out of the zone
  const a = (...xs: MapAnimal[]) => animalsToGeoJSON(xs).collection;
  const onlyPen = herdBounds(a(inside), f)!;
  const withWander = herdBounds(a(inside, farInZone), f)!;
  assert.deepEqual(withWander, onlyPen, 'an in-zone animal far from the pens is not in the fit');
  const withEscaped = herdBounds(a(inside, escaped), f)!;
  assert.ok(withEscaped[2] >= 51.615 && withEscaped[3] >= 43.912, 'the escaped animal within 3 km IS in the fit');
  const near = herdBounds(a(inside, an('near', 43.9055, 51.6005)), f)!;
  assert.ok(near[3] > 43.904, 'an animal just outside the pen is inside the fit');
  assert.ok(herdBounds(a(inside, farInZone), { type: 'FeatureCollection', features: [] })![2] >= 51.65, 'without pens every animal counts');
});
test('an out-of-zone animal beyond 3 km is not in the fit and is named by farOutsiders, nearest first; none without pens', () => {
  const f = fencesToGeoJSON([fence('f', [[43.8985, 51.599], [43.8985, 51.6016], [43.904, 51.6016], [43.904, 51.599]])]).collection;
  const far = an('far', 43.95, 51.65, { status: 'danger', label: 'Бота' }); // about 6 km
  const mid = an('mid', 43.935, 51.62, { status: 'danger' });
  const ok = an('ok', 43.95, 51.65);
  const col = animalsToGeoJSON([far, mid, ok]).collection;
  const list = farOutsiders(col, f);
  assert.deepEqual(list.map((x) => x.id), ['mid', 'far']);
  assert.ok(list[1].distanceM > 3000 && list[0].distanceM > 3000);
  assert.equal(list[1].label, 'Бота');
  const b = herdBounds(col, f)!;
  assert.ok(b[2] < 51.61 && b[3] < 43.91, 'the pens alone fill the fit');
  assert.deepEqual(farOutsiders(col, { type: 'FeatureCollection', features: [] }), []);
  assert.deepEqual(farOutsiders(animalsToGeoJSON([an('esc', 43.912, 51.615, { status: 'danger' })]).collection, f), [], 'within 3 km is in the fit instead');
});
test('metresBetween sanity: 0.001 deg of latitude is about 111 m', () => assert.ok(Math.abs(metresBetween([51, 43], [51, 43.001]) - 111.2) < 0.5));
test('clusters only above 30 drawn animals', () => {
  assert.equal(shouldCluster(CLUSTER_ABOVE), false);
  assert.equal(shouldCluster(CLUSTER_ABOVE + 1), true);
  assert.equal(shouldCluster(0), false);
});
test('50 animals convert and keep their ids', () => {
  const list = Array.from({ length: 50 }, (_, i) => an(`a${i}`, 43.6 + i * 0.001, 51.1 + i * 0.001));
  const r = animalsToGeoJSON(list);
  assert.equal(r.collection.features.length, 50);
  assert.equal(new Set(r.collection.features.map((f) => f.id)).size, 50);
});

test('a 0,0 point is invalid: skipped and counted, it never stretches the first fit', () => {
  const r = animalsToGeoJSON([an('z', 0, 0), an('ok', 43.6, 51.1)]);
  assert.equal(r.skipped, 1);
  assert.equal(r.collection.features.length, 1);
  const b = herdBounds(r.collection, { type: 'FeatureCollection', features: [] });
  assert.ok(b && b[1] > 40 && b[0] > 40);
});
test('a tap picks the feature nearest to the finger, not the first listed', () => {
  const pt = (id: string, lng: number, lat: number) => ({ id, geometry: { type: 'Point', coordinates: [lng, lat] } });
  const near = nearestFeature([51.1001, 43.6], [pt('far', 51.2, 43.6), pt('near', 51.1002, 43.6)]);
  assert.equal(near?.id, 'near');
  assert.equal(nearestFeature(null, [pt('a', 1, 1)])?.id, 'a');
  assert.equal(nearestFeature([1, 1], []), null);
});

test('the pen name is anchored on the top edge, in the middle of the width', async () => {
  const { topEdgePoint, fenceLabelPoints } = await import('./geojson.ts');
  assert.deepEqual(topEdgePoint([[0, 0], [0, 2], [4, 2], [4, 0], [0, 0]]), [2, 2]);
  // a triangle: the apex is at x=2 only for the symmetric one; the middle of the width is crossed by the slanted edge
  assert.deepEqual(topEdgePoint([[0, 0], [2, 4], [4, 0], [0, 0]]), [2, 4]);
  assert.deepEqual(topEdgePoint([[0, 0], [4, 4], [4, 0], [0, 0]]), [2, 2]);
  assert.equal(topEdgePoint([[0, 0], [1, 1]]), null);
  const pts = fenceLabelPoints(fencesToGeoJSON([fence("f", [[1, 2], [1, 4], [3, 4], [3, 2]])]).collection); // the helper takes [lat, lng]
  assert.deepEqual(pts.features[0].geometry.coordinates, [3, 3]);
});
test('the out-of-zone limit is three pen sizes at most 3 km: a small pen does not stretch the fit to a far stray', () => {
  const f = fencesToGeoJSON([fence('f', [[43.8985, 51.599], [43.8985, 51.6016], [43.904, 51.6016], [43.904, 51.599]])]).collection;
  const near = an('near', 43.906, 51.6, { status: 'danger' }); // a few hundred metres
  const stray = an('stray', 43.93, 51.65, { status: 'danger' }); // several km
  const col = animalsToGeoJSON([near, stray]).collection;
  assert.deepEqual(farOutsiders(col, f).map((x) => x.id), ['stray']);
  const b = herdBounds(col, f)!;
  assert.ok(b[3] >= 43.906 && b[3] < 43.92, 'the near stray is in the fit, the far one is not');
});

test('markerDim: only an in-zone animal with an old position is faded; an alarm, attention or no-connection marker never is', async () => {
  const { markerDim } = await import('./geojson.ts');
  assert.equal(markerDim('ok', 'stale'), 1);
  assert.equal(markerDim('ok', 'unconfirmed'), 1);
  assert.equal(markerDim('ok', 'fresh'), 0);
  for (const s of ['danger', 'warning', 'offline']) for (const c of ['fresh', 'stale', 'unconfirmed']) assert.equal(markerDim(s, c), 0, `${s}/${c}`);
});
