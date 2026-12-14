/**
 * Conservative polygon simplification for the collar (hardware-v1, branch hardware-v1, not in production).
 *
 * The collar keeps at most 64 vertices (esp/core/qc_geofence.h). The farm polygon may have up to 500.
 * The result NEVER extends outside the (1e-7 degree quantised) original polygon: the only operation is
 * "replace a chain of consecutive vertices by a chord that lies strictly inside the polygon". Such a chord
 * cuts a piece off the polygon, so the new polygon is a subset of the old one. No vertex is invented:
 * every output vertex is an original vertex. The only deviation from the user's GeoJSON is the rounding of
 * coordinates to 1e-7 degrees (at most ~0.6 cm), which is the resolution of the wire format anyway.
 *
 * All geometry is exact integer arithmetic on (lon, lat) in 1e-7 degrees. Coordinates are affine
 * (equirectangular) images of the ground, and "chord is inside the polygon" is affine invariant.
 *
 * The validity rules mirror esp/core/qc_geofence.cpp `Geofence::load` (kept in step by the cross-language test):
 * 3..64 vertices, coordinate range, extent (bbox side <= 1e7 = 1 deg), anchor latitude, no repeated vertex,
 * non-zero area, no self-intersection (non-adjacent edges share no point).
 */

export interface E7Point {
  lat: number; // int, degrees * 1e7
  lon: number; // int, degrees * 1e7
}

export const COLLAR_MAX_VERTICES = 64;
export const COLLAR_MIN_VERTICES = 3;
/** bbox side limit of the collar projection (2 * kMaxExtentE7 in qc_geofence.cpp, i.e. +-0.5 deg of the anchor). */
export const MAX_EXTENT_E7 = 10_000_000;
/** A conservative fence that loses more than this much of the border is refused instead of sent. */
export const DEFAULT_MAX_DEVIATION_M = 25;

export type SimplifyFailure =
  | 'INVALID_POLYGON'
  | 'EXTENT_TOO_LARGE'
  | 'SIMPLIFY_IMPOSSIBLE'
  | 'DEVIATION_TOO_LARGE'
  | 'INTERNAL_CHECK_FAILED';

export type SimplifyResult =
  | {
      ok: true;
      /** Open ring, counter-clockwise, 3..64 vertices, all taken from the original polygon. */
      vertices: E7Point[];
      originalVertices: number;
      /** Max distance from a point of the original border (vertices + 3 samples per edge) to the new fence, metres. */
      maxDeviationM: number;
    }
  | { ok: false; reason: SimplifyFailure; detail?: string };

const R_EARTH = 6371000; // same radius as the server and the collar
const M_PER_DEG = (Math.PI / 180) * R_EARTH;

// ---------- exact integer primitives ----------

const cross = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) =>
  (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
const sgn = (v: number) => (v > 0 ? 1 : v < 0 ? -1 : 0);

function onSeg(a: E7Point, b: E7Point, p: E7Point): boolean {
  return (
    Math.min(a.lon, b.lon) <= p.lon && p.lon <= Math.max(a.lon, b.lon) &&
    Math.min(a.lat, b.lat) <= p.lat && p.lat <= Math.max(a.lat, b.lat)
  );
}

/** True when the closed segments ab and cd share at least one point (same rule as the collar). */
export function segmentsShareAPoint(a: E7Point, b: E7Point, c: E7Point, d: E7Point): boolean {
  const d1 = cross(a.lon, a.lat, b.lon, b.lat, c.lon, c.lat);
  const d2 = cross(a.lon, a.lat, b.lon, b.lat, d.lon, d.lat);
  const d3 = cross(c.lon, c.lat, d.lon, d.lat, a.lon, a.lat);
  const d4 = cross(c.lon, c.lat, d.lon, d.lat, b.lon, b.lat);
  if (sgn(d1) * sgn(d2) < 0 && sgn(d3) * sgn(d4) < 0) return true;
  if (d1 === 0 && onSeg(a, b, c)) return true;
  if (d2 === 0 && onSeg(a, b, d)) return true;
  if (d3 === 0 && onSeg(c, d, a)) return true;
  if (d4 === 0 && onSeg(c, d, b)) return true;
  return false;
}

function area2(p: E7Point[]): number {
  let s = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    const a = p[i];
    const b = p[(i + 1) % n];
    s += (a.lon - p[0].lon) * (b.lat - p[0].lat) - (b.lon - p[0].lon) * (a.lat - p[0].lat);
  }
  return s;
}

/**
 * Same checks as `qc::Geofence::load` for an open ring. Returns null when the collar would accept it.
 * (`maxVertices` is 64 for the collar; the original polygon is checked with 500.)
 */
export function e7RingProblem(p: E7Point[], maxVertices: number): SimplifyFailure | null {
  const n = p.length;
  if (n < COLLAR_MIN_VERTICES || n > maxVertices) return 'INVALID_POLYGON';
  let minLat = p[0].lat, maxLat = p[0].lat, minLon = p[0].lon, maxLon = p[0].lon;
  for (const v of p) {
    if (!Number.isInteger(v.lat) || !Number.isInteger(v.lon)) return 'INVALID_POLYGON';
    if (v.lat < -900_000_000 || v.lat > 900_000_000 || v.lon < -1_800_000_000 || v.lon > 1_800_000_000) return 'INVALID_POLYGON';
    minLat = Math.min(minLat, v.lat); maxLat = Math.max(maxLat, v.lat);
    minLon = Math.min(minLon, v.lon); maxLon = Math.max(maxLon, v.lon);
  }
  if (maxLat - minLat > MAX_EXTENT_E7 || maxLon - minLon > MAX_EXTENT_E7) return 'EXTENT_TOO_LARGE';
  if (Math.abs(Math.trunc((minLat + maxLat) / 2)) > 850_000_000) return 'INVALID_POLYGON';
  const seen = new Set<string>();
  for (const v of p) {
    const k = `${v.lon},${v.lat}`;
    if (seen.has(k)) return 'INVALID_POLYGON';
    seen.add(k);
  }
  if (area2(p) === 0) return 'INVALID_POLYGON';
  for (let i = 0; i < n; i++) {
    const i2 = (i + 1) % n;
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      if (segmentsShareAPoint(p[i], p[i2], p[j], p[(j + 1) % n])) return 'INVALID_POLYGON';
    }
  }
  return null;
}

/** Point in polygon on DOUBLED coordinates (so that midpoints stay integer). `inclusive`: boundary counts as inside. */
function insideDoubled(px2: number, py2: number, ring: E7Point[], inclusive: boolean): boolean {
  let inside = false;
  const n = ring.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i].lon * 2, yi = ring[i].lat * 2, xj = ring[j].lon * 2, yj = ring[j].lat * 2;
    const c = cross(xi, yi, xj, yj, px2, py2);
    if (c === 0 && Math.min(xi, xj) <= px2 && px2 <= Math.max(xi, xj) && Math.min(yi, yj) <= py2 && py2 <= Math.max(yi, yj)) {
      return inclusive;
    }
    if (yi > py2 !== yj > py2) {
      // x of the edge at py2 compared with px2, exactly: sign of cross decides the side
      const left = yj > yi ? c > 0 : c < 0;
      if (left) inside = !inside;
    }
  }
  return inside;
}

// ---------- greedy chord replacement ----------

/**
 * Is the chord cur[i]-cur[j] strictly inside the polygon `cur` (CCW)? Touching the border anywhere except
 * at its two endpoints, or running along it, is refused.
 */
function chordInside(cur: E7Point[], i: number, j: number): boolean {
  const n = cur.length;
  const a = cur[i], b = cur[j];
  for (let t = 0; t < n; t++) {
    const u = cur[t];
    const v = cur[(t + 1) % n];
    if (t !== i && t !== j && cross(a.lon, a.lat, b.lon, b.lat, u.lon, u.lat) === 0 && onSeg(a, b, u)) return false; // a vertex on the chord
    const incident = t === i || t === j || (t + 1) % n === i || (t + 1) % n === j;
    if (incident) continue;
    if (segmentsShareAPoint(a, b, u, v)) return false;
  }
  return insideDoubled(a.lon + b.lon, a.lat + b.lat, cur, false);
}

interface Cand { i: number; k: number; a2: number }

function greedy(start: E7Point[], target: number, window: number, maxTests: number): E7Point[] | null {
  let cur = start.slice();
  while (cur.length > target) {
    const n = cur.length;
    const cands: Cand[] = [];
    const maxK = Math.min(window, n - 3 + 1); // keep at least 3 vertices
    for (let i = 0; i < n; i++) {
      const a = cur[i];
      let acc = 0;
      for (let k = 2; k <= maxK; k++) {
        const p = cur[(i + k - 1) % n];
        const q = cur[(i + k) % n];
        acc += (p.lon - a.lon) * (q.lat - a.lat) - (p.lat - a.lat) * (q.lon - a.lon);
        if (acc > 0) cands.push({ i, k, a2: acc });
      }
    }
    // cheapest lost area first; ties by position so that the result is deterministic
    cands.sort((x, y) => x.a2 - y.a2 || x.i - y.i || x.k - y.k);
    let done = false;
    for (let c = 0; c < cands.length && c < maxTests; c++) {
      const { i, k } = cands[c];
      const j = (i + k) % n;
      if (!chordInside(cur, i, j)) continue;
      // remove the chain strictly between i and j (cyclically)
      const drop = new Set<number>();
      for (let t = 1; t < k; t++) drop.add((i + t) % n);
      cur = cur.filter((_, idx) => !drop.has(idx));
      done = true;
      break;
    }
    if (!done) return null;
  }
  return cur;
}

// ---------- measuring ----------

function distToSegM(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Max distance (metres) of sample points of `orig` border to the region of `fence`; samples inside count 0. */
export function maxDeviationMeters(orig: E7Point[], fence: E7Point[]): number {
  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  for (const v of orig) {
    minLat = Math.min(minLat, v.lat); maxLat = Math.max(maxLat, v.lat);
    minLon = Math.min(minLon, v.lon); maxLon = Math.max(maxLon, v.lon);
  }
  const aLat = Math.trunc((minLat + maxLat) / 2);
  const aLon = Math.trunc((minLon + maxLon) / 2);
  const cosA = Math.cos((aLat * 1e-7 * Math.PI) / 180);
  const mx = (lon: number) => (lon - aLon) * 1e-7 * M_PER_DEG * cosA;
  const my = (lat: number) => (lat - aLat) * 1e-7 * M_PER_DEG;
  const f = fence.map((v) => [mx(v.lon), my(v.lat)] as const);
  let worst = 0;
  const n = orig.length;
  for (let i = 0; i < n; i++) {
    const a = orig[i], b = orig[(i + 1) % n];
    for (const t of [0, 0.25, 0.5, 0.75]) {
      const lon2 = a.lon * 2 + (b.lon - a.lon) * 2 * t; // doubled, may be fractional only for t=0.25/0.75
      const lat2 = a.lat * 2 + (b.lat - a.lat) * 2 * t;
      const lon = lon2 / 2, lat = lat2 / 2;
      // inclusive point-in-polygon on the fence (float is fine: the result is a distance, 0 vs tiny is irrelevant)
      const x = mx(lon), y = my(lat);
      let inside = false;
      let min = Infinity;
      for (let u = 0, w = f.length - 1; u < f.length; w = u++) {
        const [xi, yi] = f[u], [xj, yj] = f[w];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
        min = Math.min(min, distToSegM(x, y, xi, yi, xj, yj));
      }
      worst = Math.max(worst, inside ? 0 : min);
    }
  }
  return worst;
}

// ---------- entry points ----------

/** GeoJSON closed ring ([lng, lat] pairs) -> open ring in 1e-7 degrees, counter-clockwise. */
export function ringToE7(ring: Array<[number, number]>): E7Point[] {
  const open = ring.slice(0, -1).map(([lng, lat]) => ({ lon: Math.round(lng * 1e7), lat: Math.round(lat * 1e7) }));
  return area2(open) < 0 ? open.reverse() : open;
}

export interface SimplifyOptions {
  maxVertices?: number;
  maxDeviationM?: number;
}

/**
 * Simplify an open CCW ring (already 1e-7 quantised) to at most `maxVertices` vertices without ever growing it.
 * `ok:false` instead of a bad fence when it cannot be done within `maxDeviationM`.
 */
export function simplifyConservative(orig: E7Point[], opts: SimplifyOptions = {}): SimplifyResult {
  const maxV = opts.maxVertices ?? COLLAR_MAX_VERTICES;
  const maxDev = opts.maxDeviationM ?? DEFAULT_MAX_DEVIATION_M;
  const bad = e7RingProblem(orig, 500);
  if (bad) return { ok: false, reason: bad, detail: 'original polygon is not valid for the collar' };

  let out: E7Point[] | null = orig;
  if (orig.length > maxV) {
    out = greedy(orig, maxV, 8, 250) ?? greedy(orig, maxV, 40, 250);
    if (!out) return { ok: false, reason: 'SIMPLIFY_IMPOSSIBLE', detail: `cannot reach ${maxV} vertices without leaving the original` };
  }
  const problem = e7RingProblem(out, maxV);
  if (problem) return { ok: false, reason: 'INTERNAL_CHECK_FAILED', detail: `simplified ring rejected: ${problem}` };
  // Safety net: every output edge midpoint and vertex lies inside-or-on the original.
  for (let i = 0; i < out.length; i++) {
    const a = out[i], b = out[(i + 1) % out.length];
    if (!insideDoubled(a.lon * 2, a.lat * 2, orig, true) || !insideDoubled(a.lon + b.lon, a.lat + b.lat, orig, true)) {
      return { ok: false, reason: 'INTERNAL_CHECK_FAILED', detail: 'simplified ring leaves the original' };
    }
  }
  const dev = out === orig ? 0 : maxDeviationMeters(orig, out);
  if (dev > maxDev) return { ok: false, reason: 'DEVIATION_TOO_LARGE', detail: `max deviation ${dev.toFixed(1)} m > ${maxDev} m` };
  return { ok: true, vertices: out.map((v) => ({ ...v })), originalVertices: orig.length, maxDeviationM: Math.round(dev * 100) / 100 };
}
