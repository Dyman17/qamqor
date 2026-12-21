import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptDay } from './track-logic.ts';
import {
  BASE_PLAY_MS, DAY_MS, MAX_PAGES, PAGE_LIMIT, STEP_RATE, advanceClock, advanceSteps, buildPath, estimatePages, farmDayWindow, farmToday, gapShare, gapThreshold,
  headAt, isDayString, last24h, loadWindow, mergeOlder, neighbours, PagingError, stepDuration, tzKnown, type PageQuery, type RawRow, type Speed,
} from './track-logic.ts';

const iso = (ms: number): string => new Date(ms).toISOString();

// ---------------------------------------------------------------- farm days

test('farm day in Asia/Aqtau (UTC+5): midnight to midnight of the farm clocks', () => {
  const w = farmDayWindow('2026-12-20', 'Asia/Aqtau')!;
  assert.equal(iso(w.from), '2026-12-19T19:00:00.000Z');
  assert.equal(iso(w.to), '2026-12-20T18:59:59.999Z');
  assert.equal(w.to - w.from + 1, DAY_MS);
});

test('the day of a spring forward in Europe/Berlin is 23 hours, the day of a fall back is 25', () => {
  const a = farmDayWindow('2026-03-29', 'Europe/Berlin')!;
  assert.equal(iso(a.from), '2026-03-28T23:00:00.000Z');
  assert.equal(iso(a.to), '2026-03-29T21:59:59.999Z');
  assert.equal((a.to - a.from + 1) / 3600000, 23);
  const b = farmDayWindow('2026-10-25', 'Europe/Berlin')!;
  assert.equal(iso(b.from), '2026-10-24T22:00:00.000Z');
  assert.equal(iso(b.to), '2026-10-25T22:59:59.999Z');
  assert.equal((b.to - b.from + 1) / 3600000, 25);
  const c = farmDayWindow('2026-06-15', 'Europe/Berlin')!;
  assert.equal((c.to - c.from + 1) / 3600000, 24);
});

test('the answer does not depend on the time zone of the computer that runs it', () => {
  const was = process.env.TZ;
  try {
    const out: string[] = [];
    for (const z of ['America/New_York', 'Pacific/Auckland', 'UTC']) {
      process.env.TZ = z;
      const w = farmDayWindow('2026-12-20', 'Asia/Aqtau')!;
      out.push(`${w.from}:${w.to}`);
    }
    assert.equal(new Set(out).size, 1);
    assert.equal(farmToday(Date.parse('2026-12-20T20:00:00Z'), 'Asia/Aqtau'), '2026-12-21'); // 01:00 on the farm already the next day
    assert.equal(farmToday(Date.parse('2026-12-20T18:59:59Z'), 'Asia/Aqtau'), '2026-12-20');
  } finally { if (was === undefined) delete process.env.TZ; else process.env.TZ = was; }
});

test('bad day strings and unknown zones', () => {
  assert.equal(isDayString('2026-12-20'), true);
  assert.equal(isDayString('20.12.2026'), false);
  assert.equal(isDayString(''), false);
  assert.equal(farmDayWindow('nope', 'Asia/Aqtau'), null);
  assert.equal(tzKnown('Asia/Aqtau'), true);
  assert.equal(tzKnown('Not/AZone'), false);
  assert.throws(() => farmDayWindow('2026-12-20', 'Not/AZone'), RangeError);
});

test('last 24 hours is measured from the given now (the corrected clock), no zone needed', () => {
  assert.deepEqual(last24h(1_000_000_000_000), { from: 1_000_000_000_000 - DAY_MS, to: 1_000_000_000_000 });
});

// ---------------------------------------------------------------- paging backwards

interface P extends RawRow { n: number }
const WIN_FROM = Date.parse('2026-12-19T19:00:00Z');
const WIN_TO = WIN_FROM + DAY_MS - 1;
/** A fake server: newest `limit` rows of [from, to] (the bound is inclusive), oldest first, like the real endpoint. */
function fakeServer(total: number): { all: P[]; calls: PageQuery[]; fetchPage: (q: PageQuery) => Promise<P[]> } {
  const step = Math.floor((DAY_MS - 1) / (total - 1));
  const all: P[] = Array.from({ length: total }, (_, n) => ({ n, at: iso(WIN_FROM + n * step), lat: 43.65 + n * 1e-5, lng: 51.15 }));
  const calls: PageQuery[] = [];
  return { all, calls, fetchPage: async (q) => { calls.push(q); const rows = all.filter((r) => r.at >= q.from && r.at <= q.to); return rows.slice(-q.limit); } };
}

test('1200 points come as 500, 500 and 202 rows in exactly three requests, one at a time, without repeats', async () => {
  const s = fakeServer(1200);
  let running = 0, overlap = 0;
  const sizes: number[] = [];
  const r = await loadWindow(async (q) => { running++; overlap = Math.max(overlap, running); const rows = await s.fetchPage(q); running--; sizes.push(rows.length); return rows; }, WIN_FROM, WIN_TO);
  assert.deepEqual(sizes, [500, 500, 202]);
  assert.equal(s.calls.length, 3);
  assert.equal(overlap, 1);
  assert.equal(r.points.length, 1200);
  assert.equal(new Set(r.points.map((p) => `${p.at}|${p.lat}|${p.lng}`)).size, 1200);
  assert.equal(r.partial, false);
  // the second and third `to` are the `at` of the oldest point of the previous page
  assert.equal(s.calls[1].to, s.all[1200 - 500].at);
  assert.equal(s.calls[2].to, s.all[1200 - 999].at);
  assert.ok(s.calls.every((c) => c.limit === PAGE_LIMIT && c.from === iso(WIN_FROM)));
  assert.deepEqual(r.points.map((p) => p.n), s.all.map((p) => p.n)); // in order
});

test('5000 points stop after exactly 8 requests, the start of the window stays unloaded', async () => {
  const s = fakeServer(5000);
  const r = await loadWindow(s.fetchPage, WIN_FROM, WIN_TO);
  assert.equal(s.calls.length, MAX_PAGES);
  assert.equal(r.partial, true);
  assert.equal(r.points.length, 8 * 500 - 7);
  assert.ok(Date.parse(r.points[0].at) > WIN_FROM + 3600000); // an hour or more at the start is missing
});

test('a short first page is the whole window; a window start reached on a full page stops too', async () => {
  const a = fakeServer(30);
  assert.equal((await loadWindow(a.fetchPage, WIN_FROM, WIN_TO)).pages, 1);
  const b = fakeServer(500); // exactly one full page and the oldest point sits on the window start
  const r = await loadWindow(b.fetchPage, WIN_FROM, WIN_TO);
  assert.equal(b.calls.length, 1);
  assert.equal(r.partial, false);
});

test('a page that brings nothing new stops the loading and says partial (no loop)', async () => {
  const same: P[] = Array.from({ length: 500 }, (_, n) => ({ n, at: iso(WIN_TO - 1000), lat: 43.6, lng: 51.1 + n * 1e-6 }));
  let calls = 0;
  const r = await loadWindow(async () => { calls++; return same; }, WIN_FROM, WIN_TO);
  assert.equal(calls, 2);
  assert.equal(r.partial, true);
  assert.equal(r.points.length, 500);
});

test('an aborted load throws AbortError and sends nothing more', async () => {
  const s = fakeServer(1200);
  const ac = new AbortController();
  const p = loadWindow(async (q) => { const rows = await s.fetchPage(q); ac.abort(); return rows; }, WIN_FROM, WIN_TO, { signal: ac.signal });
  await assert.rejects(p, (e: Error) => e.name === 'AbortError');
  assert.equal(s.calls.length, 1);
});

test('a failed second page keeps the first; the retry goes on from there and does not ask for the first page again', async () => {
  const s = fakeServer(1200);
  let n = 0;
  const flaky = async (q: PageQuery): Promise<P[]> => { n++; if (n === 2) throw new Error('RATE_LIMITED'); return s.fetchPage(q); };
  let failure: PagingError<P> | null = null;
  try { await loadWindow(flaky, WIN_FROM, WIN_TO); } catch (e) { failure = e as PagingError<P>; }
  assert.ok(failure instanceof PagingError);
  assert.equal(failure!.resume.points.length, 500);
  assert.equal(failure!.resume.page, 1);
  const r = await loadWindow(flaky, WIN_FROM, WIN_TO, { resume: failure!.resume });
  assert.equal(r.points.length, 1200);
  assert.equal(r.partial, false);
  assert.equal(s.calls.length, 3); // page 1, page 2 (retried), page 3: the first page was not requested again
});

test('progress reports k and an estimate of n after the first full page', async () => {
  const s = fakeServer(1200);
  const seen: [number, number | null][] = [];
  await loadWindow(s.fetchPage, WIN_FROM, WIN_TO, { onProgress: (k, n) => seen.push([k, n]) });
  assert.equal(seen[0][1], null);
  assert.ok(seen[1][1]! >= 2 && seen[1][1]! <= MAX_PAGES);
  assert.equal(estimatePages(1, 0, 1000, 500), 2);
  assert.equal(estimatePages(1, 0, 1000, 900), MAX_PAGES);
});

test('mergeOlder: the repeated seam point is counted once, a new page in front keeps the order', () => {
  const a: P[] = [{ n: 2, at: '2026-01-01T00:02:00.000Z', lat: 1, lng: 1 }, { n: 3, at: '2026-01-01T00:03:00.000Z', lat: 1, lng: 1 }];
  const b: P[] = [{ n: 1, at: '2026-01-01T00:01:00.000Z', lat: 1, lng: 1 }, { n: 2, at: '2026-01-01T00:02:00.000Z', lat: 1, lng: 1 }];
  const m = mergeOlder(a, b);
  assert.equal(m.added, 1);
  assert.deepEqual(m.merged.map((p) => p.n), [1, 2, 3]);
  // same time, other place: a different point
  assert.equal(mergeOlder(a, [{ n: 9, at: a[0].at, lat: 2, lng: 1 }]).added, 1);
});

// ---------------------------------------------------------------- the path

const row = (min: number, extra: Partial<RawRow> = {}): RawRow => ({ at: iso(WIN_FROM + min * 60000), lat: 43.65, lng: 51.15 + min * 1e-5, accuracyM: 6, isOutside: false, ...extra });

test('timeReliable false is out of the path and counted; null and absent stay in', () => {
  const p = buildPath([row(0), row(1, { timeReliable: false }), row(2, { timeReliable: null }), row(3, { timeReliable: true }), row(4)]);
  assert.equal(p.pts.length, 4);
  assert.equal(p.unreliable, 1);
});

test('accuracy zero from the server means unknown: no number is kept; a real value stays', () => {
  const p = buildPath([row(0, { accuracyM: 0 }), row(1, { accuracyM: 6 }), row(2, { accuracyM: null }), row(3, { accuracyM: undefined })]);
  assert.deepEqual(p.pts.map((x) => x.acc), [null, 6, null, null]);
});

test('gap: wider than 3 expected intervals, 15 minutes when the interval is unknown, or another non-empty segment id', () => {
  assert.equal(gapThreshold(null), 15 * 60000);
  assert.equal(gapThreshold(0), 15 * 60000);
  assert.equal(gapThreshold(60), 180000);
  const a = buildPath([row(0), row(10), row(26)]);
  assert.deepEqual(a.gapAfter, [false, true, false]);
  const b = buildPath([row(0), row(2), row(3)], 60); // 2 minutes < 3 x 60 s
  assert.deepEqual(b.gapAfter, [false, false, false]);
  const c = buildPath([row(0), row(4), row(5)], 60);
  assert.deepEqual(c.gapAfter, [true, false, false]);
  const d = buildPath([row(0, { segmentId: 's1' }), row(1, { segmentId: 's2' }), row(2, { segmentId: null }), row(3, { segmentId: 's2' })]);
  assert.deepEqual(d.gapAfter, [true, false, false, false]);
});

test('exits are the moments inside to outside; outside ranges merge', () => {
  const p = buildPath([row(0), row(1, { isOutside: true }), row(2, { isOutside: true }), row(3), row(4, { isOutside: true }), row(5)]);
  assert.deepEqual(p.exits, [1, 4]);
  assert.equal(p.outRanges.length, 2);
  assert.equal(p.outRanges[0].from, p.pts[1].t);
  assert.equal(p.outRanges[0].to, p.pts[3].t);
  // a point outside at the very start is not an exit (nothing to compare with)
  assert.deepEqual(buildPath([row(0, { isOutside: true }), row(1, { isOutside: true })]).exits, []);
});

test('a 3 hour gap in an exact 24 hour window takes 12.5 percent of the scale', () => {
  const rows: RawRow[] = [];
  for (let m = 0; m <= 8 * 60; m += 5) rows.push(row(m));
  for (let m = 11 * 60; m <= 24 * 60 - 1; m += 5) rows.push(row(m)); // 3 h without a point: 8:00 -> 11:00
  rows.push({ ...row(24 * 60 - 1) }); rows[0] = row(0);
  const p = buildPath(rows);
  assert.equal(p.gapAfter.filter(Boolean).length, 1);
  const share = gapShare(p, WIN_FROM, WIN_FROM + DAY_MS);
  assert.ok(Math.abs(share - 0.125) < 0.01, String(share));
});

test('headAt: straight lines between points, a ring in a gap and before the first point', () => {
  const p = buildPath([row(0), row(2), row(40), row(42, { isOutside: true })]);
  const t0 = p.pts[0].t;
  const h = headAt(p, t0 + 60000)!; // half way between point 0 and point 1
  assert.equal(h.kind, 'in');
  assert.ok(Math.abs(h.lng - (p.pts[0].lng + p.pts[1].lng) / 2) < 1e-12);
  assert.equal(headAt(p, t0 - 1000)!.kind, 'nodata');
  assert.equal(headAt(p, t0 - 1000)!.idx, -1);
  const g = headAt(p, t0 + 10 * 60000)!; // inside the 38 minute gap
  assert.equal(g.kind, 'nodata');
  assert.equal(g.lng, p.pts[1].lng);
  assert.equal(headAt(p, p.pts[2].t)!.kind, 'in'); // on the first point after the gap
  assert.equal(headAt(p, p.pts[3].t)!.kind, 'out');
  assert.equal(headAt(p, p.pts[3].t + 30 * 60000)!.kind, 'nodata'); // long after the last point
  assert.equal(headAt(buildPath([]), 0), null);
});

test('neighbours: previous and next point around a moment, none at the ends', () => {
  const pts = [{ t: 10 }, { t: 20 }, { t: 30 }];
  assert.deepEqual(neighbours(pts, 20), { prev: 0, next: 2 });
  assert.deepEqual(neighbours(pts, 25), { prev: 1, next: 2 });
  assert.deepEqual(neighbours(pts, 10), { prev: null, next: 1 });
  assert.deepEqual(neighbours(pts, 30), { prev: 1, next: null });
});

// ---------------------------------------------------------------- the playback clock

function runClock(speed: Speed, frameMs: number, len = DAY_MS): number {
  let c = 0, ms = 0;
  for (;;) { const r = advanceClock(c, frameMs, speed, len); ms += frameMs; c = r.cursor; if (r.ended) return ms; if (ms > 500000) throw new Error('never ends'); }
}

test('the whole window plays in 60 s at x1, 30 s at x2, 15 s at x4 (16 ms frames)', () => {
  assert.ok(Math.abs(runClock(1, 16) - 60000) <= 16, String(runClock(1, 16)));
  assert.ok(Math.abs(runClock(2, 16) - 30000) <= 16);
  assert.ok(Math.abs(runClock(4, 16) - 15000) <= 16);
  assert.ok(Math.abs(runClock(1, 16, 23 * 3600000) - 60000) <= 16); // a 23 hour day also takes a minute
  assert.equal(BASE_PLAY_MS, 60000);
});

test('a frame after a long pause is cut: the head does not jump over the path', () => {
  const r = advanceClock(0, 5000, 1, DAY_MS);
  assert.ok(r.cursor <= 250 * (DAY_MS / BASE_PLAY_MS) + 1);
  assert.equal(r.ended, false);
});

test('stepped playback (reduced motion): 2, 4 and 8 points a second; the time is the number of points over the rate', () => {
  const N = 40;
  for (const s of [1, 2, 4] as Speed[]) {
    let idx = -1, acc = 0, ms = 0;
    for (;;) { const r = advanceSteps(idx, acc, 16, s, N); idx = r.idx; acc = r.acc; ms += 16; if (r.ended) break; if (ms > 100000) throw new Error('never ends'); }
    const expect = stepDuration(N, s) * 1000;
    assert.ok(Math.abs(ms - expect) <= 40, `${s}: ${ms} vs ${expect}`);
    assert.equal(STEP_RATE[s] * (ms / 1000) >= N - 1, true);
  }
  // it never leaves the last point
  assert.equal(advanceSteps(N - 1, 0, 250, 4, N).idx, N - 1);
});

test('date field: only a complete, real date commits; typing toward a year never does', () => {
  const max = '2026-12-21';
  assert.equal(acceptDay('', max), null);
  assert.equal(acceptDay('2026-12', max), null);
  for (const partial of ['0002-12-20', '0020-12-20', '0202-12-20', '1999-12-20']) assert.equal(acceptDay(partial, max), null, partial);
  assert.equal(acceptDay('2026-02-30', max), null);
  assert.equal(acceptDay('2026-13-01', max), null);
  assert.equal(acceptDay('2026-12-20', max), '2026-12-20');
  assert.equal(acceptDay('2024-02-29', max), '2024-02-29');
  assert.equal(acceptDay('2026-12-25', max), max, 'a later day is moved back to today');
  assert.equal(acceptDay('2026-12-25', ''), '2026-12-25', 'with no known zone nothing clamps');
});
