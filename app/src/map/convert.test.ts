import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toMapAnimals, toMapFences } from './convert.ts';
import { fencesToGeoJSON } from './geojson.ts';

const NOW = Date.parse('2026-12-15T12:00:00Z');
const a = (over: object = {}) => ({ id: 'a1', name: 'Бурёнка', status: 'ok', lat: 43.6, lng: 51.1, collarId: 'c', lastSeenAt: new Date(NOW - 60000).toISOString(), isDemo: false, ...over });
const text = { label: (x: { name: string; isDemo: boolean }) => (x.isDemo ? `Демо ${x.name}` : x.name), a11y: (x: { name: string }, c: string) => `${x.name} ${c}` };

test('animals keep their position, get a confidence and a label', () => {
  const [m] = toMapAnimals([a({ isDemo: true })], NOW, text);
  assert.equal(m.label, 'Демо Бурёнка');
  assert.equal(m.confidence, 'fresh');
  assert.equal(m.lat, 43.6);
});
test('an unknown status is drawn as offline, never as ok', () => {
  assert.equal(toMapAnimals([a({ status: 'weird' })], NOW, text)[0].status, 'offline');
});
test('a silent collar is stale', () => {
  assert.equal(toMapAnimals([a({ lastSeenAt: new Date(NOW - 3600000).toISOString() })], NOW, text)[0].confidence, 'stale');
});
test('fence coordinates [lng, lat] become {lat, lng}', () => {
  const [f] = toMapFences([{ id: 'p', name: 'Загон', isDemo: false, polygon: { coordinates: [[[51.1, 43.6], [51.2, 43.6], [51.2, 43.7]]] } }], (p) => p.name);
  assert.deepEqual(f.ring[0], { lng: 51.1, lat: 43.6 });
});
test('a pen without a polygon gives an empty ring (skipped later by the GeoJSON converter)', () => {
  assert.deepEqual(toMapFences([{ id: 'p', name: 'x', isDemo: false, polygon: null }], (p) => p.name)[0].ring, []);
});

test('a null vertex or a non-array coordinate never throws: the fence is skipped and counted', () => {
  const bad = [
    { id: 'p1', name: 'a', isDemo: false, polygon: { coordinates: [[[51.1, 43.6], null, [51.2, 43.7], [51.3, 43.6]]] } },
    { id: 'p2', name: 'b', isDemo: false, polygon: { coordinates: 'x' } },
    { id: 'p3', name: 'c', isDemo: false, polygon: { coordinates: [[[51.1, 43.6], [51.2, 43.6], [51.2, 43.7]]] } },
  ] as never;
  const fences = toMapFences(bad, (p) => p.name);
  const r = fencesToGeoJSON(fences);
  assert.equal(r.skipped, 2);
  assert.equal(r.collection.features.length, 1);
});
