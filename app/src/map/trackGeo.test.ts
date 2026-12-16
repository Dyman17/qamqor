import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trackToGeoJSON, trackBounds, ringContains, fenceAt, declutterTrack, metresPerDp } from './trackGeo.ts';
import { buildTrack } from '../track/segments.ts';
import type { TrackPoint } from '../types';

const T0 = Date.parse('2026-12-15T06:00:00Z');
const pt = (m: number, o: Partial<TrackPoint> = {}): TrackPoint => ({ lat: 43.9 + m * 0.0001, lng: 51.6 + m * 0.0001, accuracyM: 6, at: new Date(T0 + m * 60000).toISOString(), isOutside: false, source: 'GPS', timeReliable: true, backfill: false, segmentId: 's1', ...o });

test('trackGeo: a line is [lng, lat]; no line crosses between segments', () => {
  const g = trackToGeoJSON(buildTrack([pt(0), pt(5), pt(300, { segmentId: 's2' }), pt(305, { segmentId: 's2' })]));
  assert.equal(g.lines.features.length, 2);
  assert.deepEqual(g.lines.features[0].geometry.coordinates[0], [51.6, 43.9]);
  const longest = Math.max(...g.lines.features.map((f) => f.geometry.coordinates.length));
  assert.equal(longest, 2);
  assert.equal(g.starts.features.length, 2, 'the start of each segment');
});

test('trackGeo: the part outside is red, the rest is not', () => {
  const g = trackToGeoJSON(buildTrack([pt(0), pt(5), pt(10, { isOutside: true }), pt(15, { isOutside: true })]));
  assert.deepEqual(g.lines.features.map((f) => f.properties.kind), ['in', 'out']);
});

test('trackGeo: manual and unlinked are dots, unreliable is a grey ring, none of them a line', () => {
  const g = trackToGeoJSON(buildTrack([pt(0, { source: 'MANUAL', segmentId: 'm' }), pt(1, { source: 'MANUAL', segmentId: 'm' }), pt(50, { timeReliable: false, segmentId: 'u' }), pt(90, { segmentId: null })]));
  assert.equal(g.lines.features.length, 0);
  assert.equal(g.dots.features.length, 3, '2 manual + 1 unlinked');
  assert.equal(g.rings.features.length, 1);
});

test('trackGeo: nothing for an empty track; one reliable point is a start marker', () => {
  const e = trackToGeoJSON(buildTrack([]));
  assert.equal(e.lines.features.length + e.dots.features.length + e.rings.features.length + e.starts.features.length, 0);
  const one = trackToGeoJSON(buildTrack([pt(0)]));
  assert.equal(one.lines.features.length, 0);
  assert.equal(one.starts.features.length, 1);
});

test('trackBounds: west, south, east, north of every point; null for nothing', () => {
  assert.equal(trackBounds(buildTrack([])), null);
  const b = trackBounds(buildTrack([pt(0), pt(10)]));
  assert.ok(b && [51.6, 43.9, 51.601, 43.901].every((v, i) => Math.abs(v - b[i]) < 1e-9));
});

test('ringContains: inside, outside, on the vertex side, a degenerate ring', () => {
  const sq = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  assert.equal(ringContains(sq, 5, 5), true);
  assert.equal(ringContains(sq, 15, 5), false);
  assert.equal(ringContains(sq, -1, -1), false);
  assert.equal(ringContains(sq.slice(0, 2), 5, 0), false);
  assert.equal(ringContains([], 1, 1), false);
  const concave = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 5, y: 3 }, { x: 0, y: 10 }];
  assert.equal(ringContains(concave, 5, 8), false, 'in the notch of a concave pen');
  assert.equal(ringContains(concave, 5, 1), true);
});

test('fenceAt: the pen under the tap; of nested pens the smallest; none outside', () => {
  const sq = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
  const pens = [{ id: 'big', xy: sq(0, 0, 100, 100) }, { id: 'small', xy: sq(40, 40, 60, 60) }, { id: 'far', xy: sq(200, 0, 300, 100) }];
  assert.equal(fenceAt(pens, 50, 50), 'small');
  assert.equal(fenceAt(pens, 10, 10), 'big');
  assert.equal(fenceAt(pens, 250, 50), 'far');
  assert.equal(fenceAt(pens, 150, 50), null);
  assert.equal(fenceAt([], 1, 1), null);
});

test('declutterTrack: dots, rings and starts under the animal are dropped, the lines and the far marks stay', () => {
  const g = trackToGeoJSON(buildTrack([pt(0), pt(5), pt(40, { segmentId: 's9', timeReliable: false })]));
  assert.ok(g.starts.features.length >= 1 && g.rings.features.length === 1);
  const here: [number, number] = [51.6 + 40 * 0.0001, 43.9 + 40 * 0.0001];
  const m12 = 12 * metresPerDp(15, 43.9);
  const d = declutterTrack(g, here, m12);
  assert.equal(d.rings.features.length, 0, 'the ring at the animal');
  assert.equal(d.lines.features.length, g.lines.features.length);
  assert.equal(d.starts.features.length, g.starts.features.length - g.starts.features.filter((f) => Math.abs(f.geometry.coordinates[0] - here[0]) < 1e-9).length);
  assert.equal(declutterTrack(g, null, m12), g);
  assert.equal(declutterTrack(g, here, 0), g);
});
test('metresPerDp halves with each zoom step', () => {
  assert.ok(Math.abs(metresPerDp(15, 43.9) * 2 - metresPerDp(14, 43.9)) < 1e-9);
  assert.ok(metresPerDp(15, 43.9) > 1.5 && metresPerDp(15, 43.9) < 2);
});
