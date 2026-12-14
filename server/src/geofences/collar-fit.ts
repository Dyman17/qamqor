/**
 * Does a fence fit the collar? A port of the 'collar' profile of app/src/fence/geometry.ts (validateOpenRing), same codes, same order, same
 * 0-based point / edge indexes, so that the app can show the server's answer with the words it already has. Both are checked against the shared
 * vector file (esp/core/tests/vectors/geofence-vectors.json) and against each other (server/test/geofence-safe-save.spec.ts).
 * ADDITIVE information only: the server still accepts 3..500 points (polygon.ts); a fence that does not fit is saved and shown, and the collar is
 * told no polygon (the server judges the zone) by the collar-config service.
 */
export type CollarProblemCode =
  | 'TOO_FEW_POINTS'
  | 'TOO_MANY_POINTS'
  | 'BAD_COORDINATE'
  | 'OUT_OF_RANGE'
  | 'DUPLICATE_POINT'
  | 'ZERO_AREA'
  | 'SELF_INTERSECTION'
  | 'EXTENT_TOO_LARGE'
  | 'ANCHOR_LATITUDE';

export interface CollarProblem {
  code: CollarProblemCode;
  points?: number[];
  edges?: number[];
}

export interface CollarFit {
  fits: boolean;
  problems: CollarProblem[];
}

type Pt = [number, number];
export const COLLAR_MIN_POINTS = 3;
export const COLLAR_MAX_POINTS = 64;
/** 1 degree in 1e-7 degrees (collar bounding-box side limit per axis). */
const MAX_EXTENT_E7 = 10_000_000;
const MAX_ANCHOR_LAT_E7 = 850_000_000;

const toE7 = (deg: number): number => Math.round(deg * 1e7);
const cross = (a: Pt, b: Pt, c: Pt) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const sgn = (v: number) => (v > 0 ? 1 : v < 0 ? -1 : 0);
const onSeg = (a: Pt, b: Pt, p: Pt) =>
  Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]);

function share(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const d1 = cross(a, b, c), d2 = cross(a, b, d), d3 = cross(c, d, a), d4 = cross(c, d, b);
  if (sgn(d1) * sgn(d2) < 0 && sgn(d3) * sgn(d4) < 0) return true;
  if (d1 === 0 && onSeg(a, b, c)) return true;
  if (d2 === 0 && onSeg(a, b, d)) return true;
  if (d3 === 0 && onSeg(c, d, a)) return true;
  if (d4 === 0 && onSeg(c, d, b)) return true;
  return false;
}

function area2(p: Pt[]): number {
  let s = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    const a = p[i], b = p[(i + 1) % n];
    s += (a[0] - p[0][0]) * (b[1] - p[0][1]) - (b[0] - p[0][0]) * (a[1] - p[0][1]);
  }
  return s;
}

const isCoord = (p: unknown): p is Pt =>
  Array.isArray(p) && p.length >= 2 && typeof p[0] === 'number' && typeof p[1] === 'number' && Number.isFinite(p[0]) && Number.isFinite(p[1]);

/** Every problem of an OPEN ring (no repeated closing point) for the collar, in a stable order. Empty = the collar takes it. */
export function collarProblemsOfOpenRing(open: ReadonlyArray<unknown>): CollarProblem[] {
  const out: CollarProblem[] = [];
  const n = open.length;
  if (n < COLLAR_MIN_POINTS) out.push({ code: 'TOO_FEW_POINTS' });
  if (n > COLLAR_MAX_POINTS) out.push({ code: 'TOO_MANY_POINTS' });
  const bad: number[] = [];
  open.forEach((p, i) => { if (!isCoord(p)) bad.push(i); });
  if (bad.length) return [...out, { code: 'BAD_COORDINATE', points: bad }];
  const raw = open as Pt[];
  const range: number[] = [];
  raw.forEach((p, i) => { if (Math.abs(p[0]) > 180 || Math.abs(p[1]) > 90) range.push(i); });
  if (range.length) return [...out, { code: 'OUT_OF_RANGE', points: range }];
  if (n === 0) return out;

  const g: Pt[] = raw.map((p) => [toE7(p[0]), toE7(p[1])] as Pt);
  let minX = g[0][0], maxX = g[0][0], minY = g[0][1], maxY = g[0][1];
  for (const p of g) {
    minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]);
    minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]);
  }
  let extentBad = false;
  if (maxX - minX > MAX_EXTENT_E7 || maxY - minY > MAX_EXTENT_E7) {
    out.push({ code: 'EXTENT_TOO_LARGE' });
    extentBad = true;
  }
  if (Math.abs(Math.trunc((minY + maxY) / 2)) > MAX_ANCHOR_LAT_E7) out.push({ code: 'ANCHOR_LATITUDE' });

  const seen = new Map<string, number>();
  g.forEach((p, i) => {
    const k = `${p[0]},${p[1]}`;
    const first = seen.get(k);
    if (first !== undefined) out.push({ code: 'DUPLICATE_POINT', points: [first, i] });
    else seen.set(k, i);
  });

  if (n < COLLAR_MIN_POINTS) return out;
  if (!extentBad && area2(g) === 0) out.push({ code: 'ZERO_AREA' });
  if (!extentBad) {
    for (let i = 0; i < n; i++) {
      const a = g[i], b = g[(i + 1) % n];
      for (let j = i + 1; j < n; j++) {
        if (j === i + 1 || (i === 0 && j === n - 1)) continue;
        if (share(a, b, g[j], g[(j + 1) % n])) out.push({ code: 'SELF_INTERSECTION', edges: [i, j] });
      }
    }
  }
  return out;
}

/** The fit of a stored GeoJSON Polygon (one closed ring). A shape that is not a closed ring of coordinates reports BAD_COORDINATE. */
export function collarFitOf(polygon: any): CollarFit {
  const ring = polygon?.coordinates?.[0] ?? polygon?.geometry?.coordinates?.[0];
  if (!Array.isArray(ring) || ring.length < 2) return { fits: false, problems: [{ code: 'BAD_COORDINATE' }] };
  const f = ring[0], l = ring[ring.length - 1];
  const closed = isCoord(f) && isCoord(l) && f[0] === l[0] && f[1] === l[1];
  const open = closed ? ring.slice(0, -1) : ring;
  const problems = collarProblemsOfOpenRing(open);
  if (!closed) problems.unshift({ code: 'BAD_COORDINATE' });
  return { fits: problems.length === 0, problems };
}
