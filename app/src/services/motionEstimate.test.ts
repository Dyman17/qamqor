import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateMotion, compassOf, distanceM } from './motionEstimate.ts';
import type { TrackPoint } from '../types';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const at = (minAgo: number) => new Date(NOW - minAgo * 60000).toISOString();
const P = (minAgo: number, lat: number, lng: number, x: Partial<TrackPoint> = {}): TrackPoint => ({ lat, lng, accuracyM: 5, at: at(minAgo), isOutside: false, source: 'GPS', timeReliable: true, backfill: false, segmentId: 's', ...x });
const D = 0.001; // about 111 m of latitude
const BASE = { lat: 44, lng: 51 };
const moveTo = (dLat: number, dLng: number, x: Partial<TrackPoint> = {}) => estimateMotion([P(6, BASE.lat, BASE.lng, x), P(3, BASE.lat + dLat, BASE.lng + dLng, x)], NOW);

test('four cardinal directions', () => {
  const dir = (m: ReturnType<typeof moveTo>) => (m.kind === 'moving' ? m.heading : m.kind);
  assert.equal(dir(moveTo(D, 0)), 'N');
  assert.equal(dir(moveTo(0, D)), 'E');
  assert.equal(dir(moveTo(-D, 0)), 'S');
  assert.equal(dir(moveTo(0, -D)), 'W');
  assert.equal(dir(moveTo(D, D * 1.4)), 'NE');
});

test('speed is distance over time', () => {
  const m = moveTo(D, 0); // ~111 m in 3 min = ~2.2 km/h
  assert.equal(m.kind, 'moving');
  if (m.kind === 'moving') assert.ok(Math.abs(m.speedKmh - 2.23) < 0.1, String(m.speedKmh));
});

test('359 and 1 degrees are both north, 22.4 north, 22.6 north-east, 337.4 north-west', () => {
  assert.equal(compassOf(359), 'N');
  assert.equal(compassOf(0), 'N');
  assert.equal(compassOf(1), 'N');
  assert.equal(compassOf(22.4), 'N');
  assert.equal(compassOf(22.6), 'NE');
  assert.equal(compassOf(337.4), 'NW');
  assert.equal(compassOf(337.6), 'N');
  assert.equal(compassOf(-10), 'N');
  assert.equal(compassOf(360), 'N');
});

test('a track crossing the 0/180 meridian side by side stays east', () => {
  const m = estimateMotion([P(6, 44, 179.9995), P(3, 44, -179.9995)], NOW);
  assert.equal(m.kind, 'moving');
  if (m.kind === 'moving') assert.equal(m.heading, 'E');
});

test('equal timestamps: unknown', () => {
  const m = estimateMotion([P(3, 44, 51), P(3, 44.001, 51)], NOW);
  assert.deepEqual(m, { kind: 'unknown', reason: 'order' });
});

test('jitter inside the accuracy floor is still, not moving', () => {
  assert.equal(moveTo(0.00004, 0.00004).kind, 'still'); // ~6 m, floor 10 m
  assert.equal(moveTo(0, 0).kind, 'still');
});

test('accuracy 36 m: 60 m apart is still, 100 m is moving', () => {
  assert.equal(moveTo(0.0005, 0, { accuracyM: 36 }).kind, 'still'); // 55 m < 72 m
  assert.equal(moveTo(0.0010, 0, { accuracyM: 36 }).kind, 'moving'); // 111 m > 72 m
});

test('accuracy 0 or missing is not "perfect": the conservative default (25 m each) applies', () => {
  assert.equal(moveTo(0.0003, 0, { accuracyM: 0 }).kind, 'still'); // 33 m < 50 m
  assert.equal(moveTo(0.0003, 0, { accuracyM: null }).kind, 'still');
  assert.equal(moveTo(0.0003, 0, { accuracyM: 5 }).kind, 'moving');
  assert.equal(moveTo(0.0010, 0, { accuracyM: 0 }).kind, 'moving');
});

test('an old newest point is unknown (the animal may be anywhere now)', () => {
  const m = estimateMotion([P(16, 44, 51), P(12, 44.001, 51)], NOW);
  assert.deepEqual(m, { kind: 'unknown', reason: 'old' });
  assert.equal(estimateMotion([P(12, 44, 51), P(9, 44.001, 51)], NOW).kind, 'moving');
});

test('a gap over 10 minutes between the points: unknown', () => {
  assert.deepEqual(estimateMotion([P(9.9, 44, 51), P(1, 44.001, 51)], NOW).kind, 'moving');
  assert.deepEqual(estimateMotion([P(12, 44, 51, {}), P(1, 44.001, 51)], NOW), { kind: 'unknown', reason: 'gap' });
});

test('manual, demo and older-server points are unknown', () => {
  assert.deepEqual(moveTo(D, 0, { source: 'MANUAL' }), { kind: 'unknown', reason: 'source' });
  assert.deepEqual(moveTo(D, 0, { source: 'DEMO' }), { kind: 'unknown', reason: 'source' });
  assert.deepEqual(moveTo(D, 0, { source: undefined }), { kind: 'unknown', reason: 'source' });
  const mixed = estimateMotion([P(6, 44, 51), P(3, 44.001, 51, { source: 'MANUAL' })], NOW);
  assert.equal(mixed.kind, 'unknown');
});

test('unreliable time, different or missing segment: unknown', () => {
  assert.deepEqual(moveTo(D, 0, { timeReliable: false }), { kind: 'unknown', reason: 'time' });
  assert.deepEqual(moveTo(D, 0, { timeReliable: null }), { kind: 'unknown', reason: 'time' });
  assert.deepEqual(estimateMotion([P(6, 44, 51, { segmentId: 'a' }), P(3, 44.001, 51, { segmentId: 'b' })], NOW), { kind: 'unknown', reason: 'segment' });
  assert.deepEqual(moveTo(D, 0, { segmentId: null }), { kind: 'unknown', reason: 'segment' });
});

test('fewer than two points, unordered input, and a glitch jump', () => {
  assert.deepEqual(estimateMotion([], NOW), { kind: 'unknown', reason: 'few' });
  assert.deepEqual(estimateMotion([P(3, 44, 51)], NOW), { kind: 'unknown', reason: 'few' });
  const m = estimateMotion([P(3, 44.001, 51), P(6, 44, 51), P(30, 50, 60)], NOW);
  assert.equal(m.kind, 'moving'); // the two newest, whatever the input order
  assert.deepEqual(moveTo(0.05, 0), { kind: 'unknown', reason: 'implausible' }); // 5.5 km in 3 min
});

test('distanceM sanity', () => {
  assert.ok(Math.abs(distanceM({ lat: 44, lng: 51 }, { lat: 44.001, lng: 51 }) - 111.2) < 0.5);
});
