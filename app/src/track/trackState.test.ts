import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initTrack, trackReduce } from './trackState.ts';
import { TRACK_LIMIT } from './segments.ts';
import type { TrackPoint } from '../types';

const pt = (m: number): TrackPoint => ({ lat: 43.9, lng: 51.6 + m * 0.0001, accuracyM: 5, at: new Date(Date.UTC(2026, 11, 15, 6, m)).toISOString(), isOutside: false });
const many = (from: number, n: number) => Array.from({ length: n }, (_, i) => pt(from + i));

test('track state: starts loading with nothing, "no points" is not said before an answer', () => {
  const s = initTrack('day');
  assert.deepEqual([s.status, s.points.length, s.at], ['loading', 0, null]);
});

test('track state: an answer is ready; a full page (500) says more may exist', () => {
  let s = trackReduce(initTrack('day'), { type: 'ok', range: 'day', points: many(0, 10), now: 5 });
  assert.deepEqual([s.status, s.points.length, s.truncated, s.at], ['ready', 10, false, 5]);
  s = trackReduce(initTrack('day'), { type: 'ok', range: 'day', points: many(0, TRACK_LIMIT), now: 5 });
  assert.equal(s.truncated, true);
});

test('track state: 0 points is a ready state with an empty list', () => {
  const s = trackReduce(initTrack('day'), { type: 'ok', range: 'day', points: [], now: 5 });
  assert.deepEqual([s.status, s.points.length], ['ready', 0]);
});

test('track state: a failure with nothing to show is an error; with an earlier result it keeps it, marked stale', () => {
  assert.equal(trackReduce(initTrack('day'), { type: 'fail', range: 'day' }).status, 'error');
  let s = trackReduce(initTrack('day'), { type: 'ok', range: 'day', points: many(0, 3), now: 5 });
  s = trackReduce(s, { type: 'start', range: 'day' });
  s = trackReduce(s, { type: 'fail', range: 'day' });
  assert.deepEqual([s.status, s.points.length, s.stale, s.at], ['ready', 3, true, 5]);
  s = trackReduce(s, { type: 'ok', range: 'day', points: many(0, 4), now: 9 });
  assert.deepEqual([s.stale, s.points.length, s.at], [false, 4, 9], 'a success clears the mark');
});

test('track state: changing the range forgets the other range and loads again', () => {
  let s = trackReduce(initTrack('day'), { type: 'ok', range: 'day', points: many(0, 3), now: 5 });
  s = trackReduce(s, { type: 'start', range: 'week' });
  assert.deepEqual([s.range, s.status, s.points.length, s.at], ['week', 'loading', 0, null]);
});

test('track state: an answer for another range (a late one) is ignored', () => {
  let s = trackReduce(initTrack('day'), { type: 'start', range: 'week' });
  const before = s;
  s = trackReduce(s, { type: 'ok', range: 'day', points: many(0, 3), now: 5 });
  assert.equal(s, before);
  s = trackReduce(s, { type: 'fail', range: 'day' });
  assert.equal(s, before);
});

test('track state: older points are merged without doubling the edge point; a short page ends the history', () => {
  let s = trackReduce(initTrack('week'), { type: 'ok', range: 'week', points: many(100, TRACK_LIMIT), now: 5 });
  assert.equal(s.truncated, true);
  s = trackReduce(s, { type: 'olderStart' });
  assert.equal(s.more, 'loading');
  const older = [...many(50, 50), s.points[0]]; // the inclusive edge point comes back
  s = trackReduce(s, { type: 'olderOk', points: older });
  assert.equal(s.points.length, TRACK_LIMIT + 50);
  assert.equal(s.truncated, false, 'the older page was short: nothing before it');
  assert.equal(s.more, 'idle');
});

test('track state: an older page that adds nothing ends the history; a failure keeps what is shown', () => {
  let s = trackReduce(initTrack('week'), { type: 'ok', range: 'week', points: many(100, TRACK_LIMIT), now: 5 });
  s = trackReduce(s, { type: 'olderOk', points: [s.points[0]] });
  assert.deepEqual([s.truncated, s.more], [false, 'none']);
  s = trackReduce(trackReduce(initTrack('week'), { type: 'ok', range: 'week', points: many(100, TRACK_LIMIT), now: 5 }), { type: 'olderFail' });
  assert.deepEqual([s.more, s.points.length, s.truncated], ['failed', TRACK_LIMIT, true]);
});
