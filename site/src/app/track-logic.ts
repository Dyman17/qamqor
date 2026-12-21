// Path of one animal, pure logic (dashboard-v6-brief section 4). No imports: the node test runner loads this file as it is.

export const PAGE_LIMIT = 500; // the server never returns more, and keeps the NEWEST rows when it cuts
export const MAX_PAGES = 8; // about 4000 points per window
export const DAY_MS = 86400000;
export const DEFAULT_GAP_MS = 15 * 60 * 1000; // the same number as the "no link" rule (a.co.offlineRule)
export const GAP_FACTOR = 3; // a gap is a spacing wider than 3 expected intervals
export const BASE_PLAY_MS = 60000; // "x1" plays the whole window in a minute
export type Speed = 1 | 2 | 4;
export const SPEEDS: readonly Speed[] = [1, 2, 4];
/** Reduced motion: the head is put on point after point at this many points per second (4.5). */
export const STEP_RATE: Record<Speed, number> = { 1: 2, 2: 4, 4: 8 };
export const MAX_FRAME_MS = 250; // a long pause between frames (a busy tab) never makes the head jump over the path
export const EXIT_CHIPS = 6;

// ---------------------------------------------------------------- farm time (no dependencies: Intl only)

export interface Wall { y: number; m: number; d: number; h: number; mi: number; s: number }

/** What the clocks of the zone show at this moment. Throws RangeError for a zone the browser does not know. */
export function wallAt(ms: number, tz: string): Wall {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const r: Record<string, number> = {};
  for (const p of f.formatToParts(new Date(ms))) if (p.type !== 'literal') r[p.type] = Number(p.value);
  return { y: r.year, m: r.month, d: r.day, h: (r.hour ?? 0) % 24, mi: r.minute ?? 0, s: r.second ?? 0 };
}
const asUtc = (w: Wall): number => Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi, w.s);

export function tzKnown(tz: string): boolean {
  try { wallAt(0, tz); return true; } catch { return false; }
}

/** The UTC moment at which the clocks of the zone show y-m-d 00:00:00. Two corrections: the second one is for days on which the offset changes. */
export function startOfFarmDay(y: number, m: number, d: number, tz: string): number {
  const target = Date.UTC(y, m - 1, d, 0, 0, 0);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const diff = asUtc(wallAt(guess, tz)) - target;
    if (diff === 0) break;
    guess -= diff;
  }
  return guess;
}

export const isDayString = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)));

const pad2 = (n: number): string => String(n).padStart(2, '0');
/** The calendar day the zone is in at this moment, as YYYY-MM-DD. */
export function farmToday(nowMs: number, tz: string): string {
  const w = wallAt(nowMs, tz);
  return `${w.y}-${pad2(w.m)}-${pad2(w.d)}`;
}

/** [from, to] of one farm day: its first millisecond and the last one (the next day starts at to + 1). The day is not assumed to be 24 hours long. */
export function farmDayWindow(day: string, tz: string): { from: number; to: number } | null {
  if (!isDayString(day)) return null;
  const y = +day.slice(0, 4), m = +day.slice(5, 7), d = +day.slice(8, 10);
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  const from = startOfFarmDay(y, m, d, tz);
  const to = startOfFarmDay(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), tz) - 1;
  return { from, to };
}

export const last24h = (nowMs: number): { from: number; to: number } => ({ from: nowMs - DAY_MS, to: nowMs });

// ---------------------------------------------------------------- paging backwards (4.2)

export interface Timed { at: string; lat: number; lng: number }
const keyOf = (p: Timed): string => `${p.at}|${p.lat}|${p.lng}`;

/** Adds an OLDER page in front of what is loaded. The page that starts at the previous page's oldest instant repeats that point (the bound is inclusive): points with the same at, lat and lng are one. */
export function mergeOlder<P extends Timed>(acc: P[], page: P[]): { merged: P[]; added: number } {
  const seen = new Set(acc.map(keyOf));
  const fresh: P[] = [];
  for (const p of page) { const k = keyOf(p); if (!seen.has(k)) { seen.add(k); fresh.push(p); } }
  return { merged: fresh.length ? [...fresh, ...acc] : acc, added: fresh.length };
}

export interface PageQuery { from: string; to: string; limit: number }
export interface Loaded<P> { points: P[]; /** true when the oldest part of the window was not loaded */ partial: boolean; pages: number }
/** Where a failed load stopped: the pages already loaded are kept and a retry goes on from here, it does not start again. */
export interface Resume<P> { points: P[]; to: number; page: number }
export class PagingError<P> extends Error {
  readonly reason: unknown;
  readonly resume: Resume<P>;
  constructor(reason: unknown, resume: Resume<P>) { super('paging failed'); this.name = 'PagingError'; this.reason = reason; this.resume = resume; }
}

/** How many pages the window needs, guessed from how much time the pages so far covered. Only for the "k of n" text. */
export function estimatePages(k: number, fromMs: number, toMs: number, oldestMs: number): number {
  const covered = toMs - oldestMs;
  if (covered <= 0) return MAX_PAGES;
  return Math.min(MAX_PAGES, Math.max(k + 1, Math.ceil((toMs - fromMs) / covered)));
}

/**
 * One request at a time, from the newest end of the window back. `to` of the next request is the oldest `at` received.
 * Stops when a page is short, when the window start is reached, when a page brings nothing new, or after MAX_PAGES (the oldest part then stays unloaded: partial).
 * A failed request throws PagingError with what was loaded so far (RATE_LIMITED included: the caller offers "Retry" and passes `resume`).
 */
export async function loadWindow<P extends Timed>(
  fetchPage: (q: PageQuery) => Promise<P[]>,
  fromMs: number,
  toMs: number,
  o: { signal?: AbortSignal; onProgress?: (k: number, n: number | null) => void; maxPages?: number; resume?: Resume<P> } = {},
): Promise<Loaded<P>> {
  let acc: P[] = o.resume?.points ?? [];
  let to = o.resume?.to ?? toMs;
  let est: number | null = null;
  const max = o.maxPages ?? MAX_PAGES;
  const stopped = (): Error => Object.assign(new Error('aborted'), { name: 'AbortError' });
  for (let k = (o.resume?.page ?? 0) + 1; k <= max; k++) {
    if (o.signal?.aborted) throw stopped();
    o.onProgress?.(k, est);
    let page: P[];
    try {
      page = await fetchPage({ from: new Date(fromMs).toISOString(), to: new Date(to).toISOString(), limit: PAGE_LIMIT });
    } catch (e) {
      if (o.signal?.aborted) throw stopped();
      throw new PagingError(e, { points: acc, to, page: k - 1 });
    }
    if (o.signal?.aborted) throw stopped();
    const { merged, added } = mergeOlder(acc, page);
    acc = merged;
    if (page.length < PAGE_LIMIT) return { points: acc, partial: false, pages: k };
    const oldest = Math.min(...page.map((p) => Date.parse(p.at)));
    if (!(oldest > fromMs)) return { points: acc, partial: false, pages: k };
    if (added === 0) return { points: acc, partial: true, pages: k }; // the same page again: stop instead of looping
    est = estimatePages(k, fromMs, toMs, oldest);
    to = oldest;
  }
  return { points: acc, partial: true, pages: max };
}

// ---------------------------------------------------------------- the path itself

export interface RawRow extends Timed {
  accuracyM?: number | null; heartRate?: number | null; isOutside?: boolean | null;
  source?: 'GPS' | 'MANUAL' | 'DEMO' | null; timeReliable?: boolean | null; segmentId?: string | null;
}
export interface PathPoint { t: number; lat: number; lng: number; out: boolean; /** meters; only when the server really knows it (0 means unknown) */ acc: number | null; hr: number | null; manual: boolean; seg: string | null }
export interface Path {
  pts: PathPoint[];
  /** gapAfter[i]: the time from point i to point i + 1 has no data */
  gapAfter: boolean[];
  thr: number;
  /** indexes of the points where the animal went from inside to outside */
  exits: number[];
  /** time ranges (ms) spent outside the fence */
  outRanges: { from: number; to: number }[];
  /** points left out because their time is known to be wrong (timeReliable: false) */
  unreliable: number;
}

export const gapThreshold = (expectedIntervalSec?: number | null): number => (expectedIntervalSec != null && expectedIntervalSec > 0 ? GAP_FACTOR * expectedIntervalSec * 1000 : DEFAULT_GAP_MS);

/** timeReliable false is out of the path; null and absent (an old row, an old server) are in: unknown is not wrong (N7). */
export function buildPath(rows: RawRow[], expectedIntervalSec?: number | null): Path {
  const thr = gapThreshold(expectedIntervalSec);
  let unreliable = 0;
  const pts: PathPoint[] = [];
  for (const r of rows) {
    const t = Date.parse(r.at);
    if (!Number.isFinite(t) || !Number.isFinite(r.lat) || !Number.isFinite(r.lng)) continue;
    if (r.timeReliable === false) { unreliable++; continue; }
    pts.push({ t, lat: r.lat, lng: r.lng, out: r.isOutside === true, acc: r.accuracyM != null && r.accuracyM > 0 ? r.accuracyM : null, hr: r.heartRate ?? null, manual: r.source === 'MANUAL' || r.source === 'DEMO', seg: r.segmentId ?? null });
  }
  pts.sort((a, b) => a.t - b.t);
  const gapAfter: boolean[] = pts.map((p, i) => {
    const n = pts[i + 1];
    if (!n) return false;
    return n.t - p.t > thr || (!!p.seg && !!n.seg && p.seg !== n.seg);
  });
  const exits: number[] = [];
  pts.forEach((p, i) => { if (i > 0 && p.out && !pts[i - 1].out) exits.push(i); });
  const outRanges: { from: number; to: number }[] = [];
  pts.forEach((p, i) => {
    if (!p.out) return;
    const to = gapAfter[i] || !pts[i + 1] ? p.t : pts[i + 1].t;
    const last = outRanges[outRanges.length - 1];
    if (last && last.to === p.t) last.to = to; else outRanges.push({ from: p.t, to });
  });
  return { pts, gapAfter, thr, exits, outRanges, unreliable };
}

/** Index of the last point at or before t; -1 before the first. */
export function lastAtOrBefore(pts: { t: number }[], t: number): number {
  let lo = 0, hi = pts.length - 1, r = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (pts[mid].t <= t) { r = mid; lo = mid + 1; } else hi = mid - 1; }
  return r;
}

export type HeadKind = 'in' | 'out' | 'nodata';
export interface Head { idx: number; lat: number; lng: number; kind: HeadKind; /** the point the head stands on or leaves, for the accuracy and pulse text; null in a gap */ point: PathPoint | null }

/** Where the head is at time t, by straight lines between neighbours. In a gap, and before the first point, it stands on the last known point as a ring (no data). */
export function headAt(path: Path, t: number): Head | null {
  const { pts, gapAfter, thr } = path;
  if (!pts.length) return null;
  const i = lastAtOrBefore(pts, t);
  if (i < 0) return { idx: -1, lat: pts[0].lat, lng: pts[0].lng, kind: 'nodata', point: null };
  const p = pts[i];
  if (i === pts.length - 1) return { idx: i, lat: p.lat, lng: p.lng, kind: t - p.t > thr ? 'nodata' : p.out ? 'out' : 'in', point: t - p.t > thr ? null : p };
  if (gapAfter[i] && t > p.t) return { idx: i, lat: p.lat, lng: p.lng, kind: 'nodata', point: null };
  const n = pts[i + 1];
  const f = n.t === p.t ? 0 : (t - p.t) / (n.t - p.t);
  return { idx: i, lat: p.lat + (n.lat - p.lat) * f, lng: p.lng + (n.lng - p.lng) * f, kind: p.out ? 'out' : 'in', point: p };
}

/** The previous point strictly before t and the next one strictly after (the step buttons and the arrow keys). */
export function neighbours(pts: { t: number }[], t: number): { prev: number | null; next: number | null } {
  const EPS = 0.5;
  let prev: number | null = null, next: number | null = null;
  for (let i = 0; i < pts.length; i++) {
    if (pts[i].t < t - EPS) prev = i;
    if (pts[i].t > t + EPS) { next = i; break; }
  }
  return { prev, next };
}

/** Share (0..1) of the window the gaps take on the linear scale. */
export function gapShare(path: Path, fromMs: number, toMs: number): number {
  const len = toMs - fromMs;
  if (len <= 0) return 0;
  let sum = 0;
  path.pts.forEach((p, i) => { if (path.gapAfter[i]) sum += path.pts[i + 1].t - p.t; });
  return sum / len;
}

// ---------------------------------------------------------------- the playback clock (4.5)

/** Moves the cursor along the window. x1 plays the whole window in BASE_PLAY_MS, x2 in half, x4 in a quarter. A long frame is cut to MAX_FRAME_MS. */
export function advanceClock(cursor: number, dtMs: number, speed: Speed, windowLen: number): { cursor: number; ended: boolean } {
  const dt = Math.min(Math.max(dtMs, 0), MAX_FRAME_MS);
  const next = cursor + dt * (windowLen / BASE_PLAY_MS) * speed;
  return next >= windowLen ? { cursor: windowLen, ended: true } : { cursor: next, ended: false };
}

/** Reduced motion: whole points. `acc` carries the fraction of a step between frames. idx is the point the head stands on (-1 before the first). */
export function advanceSteps(idx: number, acc: number, dtMs: number, speed: Speed, count: number): { idx: number; acc: number; ended: boolean } {
  const dt = Math.min(Math.max(dtMs, 0), MAX_FRAME_MS);
  let a = acc + (dt / 1000) * STEP_RATE[speed];
  let i = idx;
  while (a >= 1 && i < count - 1) { a -= 1; i++; }
  return { idx: i, acc: i >= count - 1 ? 0 : a, ended: i >= count - 1 };
}

/** Time a stepped playback needs, seconds: whole points divided by the rate. */
export const stepDuration = (count: number, speed: Speed): number => count / STEP_RATE[speed];

export const speedLabel = (s: Speed): string => `×${s}`;

/** The earliest year the date field may commit: typing "0002", "0020", "0202" on the way to "2026" is not a day to load. */
export const MIN_DAY_YEAR = 2000;

/**
 * What a typed or picked value of the date field means: a complete, real date no earlier than MIN_DAY_YEAR, never after `maxDay`
 * (a later one is moved back to it); null while it is incomplete or not a date. The caller loads only on a non-null answer.
 */
export function acceptDay(value: string, maxDay: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (y < MIN_DAY_YEAR) return null;
  const probe = new Date(Date.UTC(y, mo - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) return null;
  return maxDay && /^\d{4}-\d{2}-\d{2}$/.test(maxDay) && value > maxDay ? maxDay : value;
}
