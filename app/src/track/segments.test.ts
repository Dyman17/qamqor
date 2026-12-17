import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTrack, durationParts, durationText, mergePoints, trackQuery, TRACK_LIMIT } from './segments.ts';
import { createT } from '../i18n/translate.ts';
import type { TrackPoint } from '../types';

const T0 = Date.parse('2026-12-15T06:00:00Z');
const min = (m: number) => new Date(T0 + m * 60000).toISOString();
let n = 0;
const pt = (m: number, o: Partial<TrackPoint> = {}): TrackPoint => ({ lat: 43.9 + (n++ % 50) * 0.0001, lng: 51.6 + m * 0.00001, accuracyM: 6, at: min(m), isOutside: false, source: 'GPS', timeReliable: true, backfill: false, segmentId: 's1', ...o });

test('segments: points of ONE segmentId are one line, a changed id is a break with no line across it', () => {
  const m = buildTrack([pt(0), pt(5), pt(10), pt(200, { segmentId: 's2' }), pt(205, { segmentId: 's2' })]);
  assert.equal(m.parts.length, 2);
  assert.deepEqual(m.parts.map((p) => [p.kind, p.points.length]), [['line', 3], ['line', 2]]);
  assert.equal(m.gaps.length, 1);
  assert.equal(m.gaps[0].ms, (200 - 10) * 60000, 'the gap is from the end of one segment to the start of the next');
  assert.equal(m.gapCount, 1);
  assert.equal(m.total, 5);
});

test('segments: the same id twice but not adjacent is two parts (never a line across other points)', () => {
  const m = buildTrack([pt(0), pt(5), pt(20, { segmentId: 'x' }), pt(30), pt(35)]);
  assert.equal(m.parts.length, 3);
});

test('segments: unsorted input is sorted by time; equal times keep their order', () => {
  const m = buildTrack([pt(10), pt(0), pt(5)]);
  assert.deepEqual(m.parts[0].points.map((p) => p.ms), [T0, T0 + 5 * 60000, T0 + 10 * 60000]);
});

test('segments: a point with unreliable time is its own ring, joined to nothing, and the next point starts a new part', () => {
  const m = buildTrack([pt(0), pt(5), pt(8, { timeReliable: false, segmentId: 's1' }), pt(12), pt(15)]);
  assert.deepEqual(m.parts.map((p) => p.kind), ['line', 'unreliable', 'line']);
  assert.equal(m.parts[1].points.length, 1);
});

test('segments: MANUAL points are dots, not a line', () => {
  const m = buildTrack([pt(0, { source: 'MANUAL', segmentId: 'm' }), pt(5, { source: 'MANUAL', segmentId: 'm' }), pt(9, { source: 'MANUAL', segmentId: 'm' })]);
  assert.equal(m.parts[0].kind, 'manual');
  assert.equal(m.parts[0].drawn.length, 0, 'no polyline for operator-set positions');
});

test('segments: DEMO and null source behave like GPS but keep their source for the words', () => {
  const m = buildTrack([pt(0, { source: 'DEMO' }), pt(5, { source: 'DEMO' }), pt(100, { source: null, segmentId: 'o' }), pt(105, { source: null, segmentId: 'o' })]);
  assert.deepEqual(m.parts.map((p) => [p.kind, p.source]), [['line', 'DEMO'], ['line', null]]);
});

test('segments: an old server (no new fields at all) never joins anything: continuity is unknown', () => {
  const bare = (m: number): TrackPoint => ({ lat: 43.9, lng: 51.6 + m * 0.0001, accuracyM: 6, at: min(m), isOutside: false });
  const m = buildTrack([bare(0), bare(5), bare(10)]);
  assert.equal(m.parts.length, 1);
  assert.equal(m.parts[0].kind, 'unlinked');
  assert.equal(m.parts[0].drawn.length, 0);
  assert.equal(m.parts[0].points.length, 3);
});

test('segments: null segmentId and a real one are different parts', () => {
  const m = buildTrack([pt(0, { segmentId: null }), pt(5, { segmentId: 's1' }), pt(10, { segmentId: 's1' })]);
  assert.deepEqual(m.parts.map((p) => p.kind), ['unlinked', 'line']);
});

test('segments: the outside part of a line is its own polyline, from the last inside point', () => {
  const m = buildTrack([pt(0), pt(5), pt(10, { isOutside: true }), pt(15, { isOutside: true }), pt(20)]);
  const d = m.parts[0].drawn;
  assert.deepEqual(d.map((x) => [x.kind, x.points.length]), [['in', 2], ['out', 3], ['in', 2]]);
  assert.equal(m.parts[0].outsideNow, false);
  assert.equal(m.parts[0].outsideFrom, T0 + 10 * 60000);
  assert.equal(m.parts[0].outsideTo, T0 + 15 * 60000);
});

test('segments: a part that ENDS outside says since when', () => {
  const m = buildTrack([pt(0), pt(5, { isOutside: true }), pt(9), pt(12, { isOutside: true }), pt(15, { isOutside: true })]);
  const p = m.parts[0];
  assert.equal(p.outsideNow, true);
  assert.equal(p.outsideSince, T0 + 12 * 60000, 'the start of the LAST outside run, not of an earlier one');
});

test('segments: 0 points, 1 point, 2 points', () => {
  assert.deepEqual(buildTrack([]).parts, []);
  assert.equal(buildTrack([]).total, 0);
  const one = buildTrack([pt(0)]);
  assert.equal(one.parts[0].kind, 'single');
  assert.equal(one.parts[0].drawn.length, 0, 'one point, no line');
  const two = buildTrack([pt(0), pt(5)]);
  assert.equal(two.parts[0].kind, 'line');
  assert.equal(two.parts[0].drawn.length, 1);
});

test('segments: 500 points in a few parts, fast and complete', () => {
  const pts: TrackPoint[] = [];
  for (let i = 0; i < TRACK_LIMIT; i++) pts.push(pt(i * 3, { segmentId: `s${Math.floor(i / 125)}` }));
  const m = buildTrack(pts);
  assert.equal(m.total, 500);
  assert.equal(m.parts.length, 4);
  assert.equal(m.parts.reduce((s, p) => s + p.points.length, 0), 500);
});

test('segments: bad points are dropped and counted, never drawn at 0,0', () => {
  const m = buildTrack([pt(0), { ...pt(1), lat: Number.NaN }, { ...pt(2), lat: 0, lng: 0 }, { ...pt(3), at: 'nope' }, { ...pt(4), lat: 120 }, pt(5)]);
  assert.equal(m.total, 2);
  assert.equal(m.dropped, 4);
});

test('segments: gaps under a minute and overlapping times say nothing', () => {
  const m = buildTrack([pt(0), pt(5), pt(5.5, { segmentId: 's2' }), pt(7, { segmentId: 's2' })]);
  assert.equal(m.gaps.length, 0);
  assert.equal(m.gapCount, 0);
});

test('segments: first and last time of the whole track; backfill is known per point', () => {
  const m = buildTrack([pt(0), pt(5, { backfill: true }), pt(10)]);
  assert.equal(m.firstMs, T0);
  assert.equal(m.lastMs, T0 + 10 * 60000);
  assert.equal(m.parts[0].points[1].backfill, true);
  assert.equal(buildTrack([]).firstMs, null);
});

// ---- merge and query ---------------------------------------------------------------------------------------------------------------

test('merge: older points are added, the repeated edge point is not doubled, result ascending', () => {
  const a = [pt(100), pt(110)];
  const older = [pt(90), pt(100, { lat: a[0].lat, lng: a[0].lng })];
  const merged = mergePoints(a, older);
  assert.equal(merged.length, 3);
  assert.deepEqual(merged.map((p) => p.at), [min(90), min(100), min(110)]);
});

test('query: 24 h and 7 d windows; "older" asks up to the earliest point already shown', () => {
  const now = T0;
  assert.equal(trackQuery('day', now, null).from, new Date(now - 24 * 3600 * 1000).toISOString());
  assert.equal(trackQuery('week', now, null).from, new Date(now - 7 * 24 * 3600 * 1000).toISOString());
  const q = trackQuery('week', now, min(-300));
  assert.equal(q.to, min(-300));
  assert.equal(q.limit, 500);
  assert.equal(trackQuery('day', now, null).to, undefined);
});

// ---- durations ---------------------------------------------------------------------------------------------------------------------

test('duration: "2 ч 14 мин", "45 мин", "1 ч", "2 дн 3 ч", never a zero part', () => {
  assert.deepEqual(durationParts(45 * 60000), [['m', 45]]);
  assert.deepEqual(durationParts(134 * 60000), [['h', 2], ['m', 14]]);
  assert.deepEqual(durationParts(60 * 60000), [['h', 1]]);
  assert.deepEqual(durationParts((2 * 24 + 3) * 3600000), [['d', 2], ['h', 3]]);
  assert.deepEqual(durationParts(2 * 24 * 3600000), [['d', 2]]);
  assert.deepEqual(durationParts(20 * 1000), [['m', 1]], 'under a minute is shown as 1 min, never as 0');
  const ru = createT('ru');
  const kk = createT('kk');
  assert.equal(durationText(134 * 60000, ru), '2 ч 14 мин');
  assert.equal(durationText(134 * 60000, kk), '2 сағ 14 мин');
  assert.equal(durationText(3 * 24 * 3600000, ru), '3 дн');
});
