import test from 'node:test';
import assert from 'node:assert/strict';
import { distanceLabel, nearestOnRing, outsideAnimals, outsideFrom, outsideReliable, type RingFence } from './outside.ts';

// a pen of about 220 x 220 m near Aktau
const LAT = 43.9, LNG = 51.6;
const dLat = 0.002, dLng = 0.002 / Math.cos((LAT * Math.PI) / 180);
const ring = [
  { lat: LAT, lng: LNG }, { lat: LAT, lng: LNG + dLng }, { lat: LAT + dLat, lng: LNG + dLng }, { lat: LAT + dLat, lng: LNG },
];
const pen: RingFence = { id: 'p1', ring };
const mLat = (m: number) => m / 110_540;
const mLng = (m: number, lat = LAT) => m / (111_320 * Math.cos((lat * Math.PI) / 180));

test('distance and side: due north, east, south, west of the pen', () => {
  const mid = { lat: LAT + dLat / 2, lng: LNG + dLng / 2 };
  const n = outsideFrom({ lat: LAT + dLat + mLat(420), lng: mid.lng }, [pen])!;
  assert.ok(Math.abs(n.distanceM - 420) < 3, `${n.distanceM}`);
  assert.equal(n.dir, 'N');
  assert.equal(outsideFrom({ lat: mid.lat, lng: LNG + dLng + mLng(300) }, [pen])!.dir, 'E');
  assert.equal(outsideFrom({ lat: LAT - mLat(300), lng: mid.lng }, [pen])!.dir, 'S');
  assert.equal(outsideFrom({ lat: mid.lat, lng: LNG - mLng(300) }, [pen])!.dir, 'W');
});

test('past a corner: the nearest point is the corner, the side is the diagonal', () => {
  const ne = outsideFrom({ lat: LAT + dLat + mLat(300), lng: LNG + dLng + mLng(300) }, [pen])!;
  assert.equal(ne.dir, 'NE');
  assert.ok(Math.abs(ne.distanceM - 424) < 6, `${ne.distanceM}`);
  assert.equal(outsideFrom({ lat: LAT - mLat(300), lng: LNG - mLng(300) }, [pen])!.dir, 'SW');
});

test('inside the pen, on no pen, on a broken ring: nothing to say', () => {
  assert.equal(outsideFrom({ lat: LAT + dLat / 2, lng: LNG + dLng / 2 }, [pen]), null);
  assert.equal(outsideFrom({ lat: LAT + 1, lng: LNG }, []), null);
  assert.equal(outsideFrom({ lat: LAT + 1, lng: LNG }, [{ id: 'x', ring: ring.slice(0, 2) }]), null);
  assert.equal(outsideFrom({ lat: LAT + 1, lng: LNG }, [{ id: 'x', ring: [{ lat: NaN, lng: 1 }, ...ring] }]), null);
  assert.equal(outsideFrom(null, [pen]), null);
  assert.equal(outsideFrom({ lat: NaN, lng: 1 }, [pen]), null);
});

test('a closed ring (first point repeated) works like an open one; the nearest of several pens wins', () => {
  const closed: RingFence = { id: 'c', ring: [...ring, ring[0]] };
  const p = { lat: LAT + dLat + mLat(100), lng: LNG + dLng / 2 };
  assert.ok(Math.abs(outsideFrom(p, [closed])!.distanceM - 100) < 2);
  const far: RingFence = { id: 'far', ring: ring.map((q) => ({ lat: q.lat + 0.05, lng: q.lng })) };
  assert.equal(outsideFrom(p, [far, pen])!.fenceId, 'p1');
});

test('nearestOnRing reports inside', () => {
  assert.equal(nearestOnRing({ lat: LAT + dLat / 2, lng: LNG + dLng / 2 }, ring)!.inside, true);
  assert.equal(nearestOnRing({ lat: LAT + 0.01, lng: LNG }, ring)!.inside, false);
});

test('rounding: tens of metres below a kilometre, one decimal with a comma from a kilometre', () => {
  const l = (m: number) => distanceLabel(m, 'м', 'км');
  assert.equal(l(423), '420\u00A0м');
  assert.equal(l(425), '430\u00A0м');
  assert.equal(l(3), '10\u00A0м');
  assert.equal(l(994), '990\u00A0м');
  assert.equal(l(996), '1,0\u00A0км');
  assert.equal(l(1340), '1,3\u00A0км');
  assert.equal(l(12_000), '12,0\u00A0км');
  assert.equal(l(NaN), '');
});

test('only a fresh position is reliable', () => {
  assert.equal(outsideReliable('fresh'), true);
  assert.equal(outsideReliable('stale'), false);
  assert.equal(outsideReliable('unconfirmed'), false);
  assert.equal(outsideReliable(undefined), false);
});

test('outsideAnimals: only status danger with a position, nearest first', () => {
  const list = [
    { id: 'a', label: 'A', status: 'danger', lat: LAT + dLat + mLat(900), lng: LNG },
    { id: 'b', label: 'B', status: 'danger', lat: LAT + dLat + mLat(200), lng: LNG },
    { id: 'c', label: 'C', status: 'ok', lat: LAT + 1, lng: LNG },
    { id: 'd', label: 'D', status: 'danger', lat: null, lng: null },
    { id: 'e', label: 'E', status: 'danger', lat: LAT + dLat / 2, lng: LNG + dLng / 2 },
  ];
  assert.deepEqual(outsideAnimals(list, [pen]).map((x) => x.id), ['b', 'a']);
  assert.deepEqual(outsideAnimals(list, []), []);
});
