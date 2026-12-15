import test from 'node:test';
import assert from 'node:assert/strict';
import { hasPlaque, markerOrder, markerSize, zoomedBounds } from './markers.ts';

test('marker sizes: outside the pen is the largest, attention 30, the rest 24', () => {
  assert.deepEqual(['danger', 'warning', 'ok', 'offline'].map(markerSize), [40, 30, 24, 24]);
});
test('a name only for an animal in trouble and for the selected one', () => {
  assert.equal(hasPlaque('danger', false), true);
  assert.equal(hasPlaque('ok', true), true);
  assert.equal(hasPlaque('ok', false), false);
  assert.equal(hasPlaque('offline', false), false);
  assert.equal(hasPlaque('warning', false), false);
});
test('the animal outside the pen is drawn last, order is stable inside a group', () => {
  const list = [{ id: 'a', status: 'danger' }, { id: 'b', status: 'ok' }, { id: 'c', status: 'warning' }, { id: 'd', status: 'ok' }, { id: 'e', status: 'offline' }];
  assert.deepEqual(markerOrder(list).map((x) => x.id), ['b', 'd', 'e', 'c', 'a']);
});
test('zoom halves the span around the anchor; level 0 changes nothing', () => {
  const b = { minLat: 0, maxLat: 4, minLng: 0, maxLng: 8 };
  assert.equal(zoomedBounds(b, 0, { lat: 1, lng: 1 }), b);
  assert.deepEqual(zoomedBounds(b, 1, null), { minLat: 1, maxLat: 3, minLng: 2, maxLng: 6 });
  assert.deepEqual(zoomedBounds(b, 2, { lat: 1, lng: 1 }), { minLat: 0.5, maxLat: 1.5, minLng: 0, maxLng: 2 });
});
