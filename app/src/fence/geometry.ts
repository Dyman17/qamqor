/**
 * Fence geometry: pure TypeScript, no React Native. Verdicts must equal the server
 * (server/src/geofences/polygon.ts) and the collar (esp/core/qc_geofence.cpp via
 * server/src/collar-config/polygon-simplify.ts e7RingProblem). Tests replay
 * esp/core/tests/vectors/geofence-vectors.json.
 *
 * Coordinates are [lng, lat] (GeoJSON order). An "open ring" has no repeated closing point.
 * Validation returns CODES (and 0-based point / edge indexes), never user-facing sentences.
 * Edge i runs from point i to point (i + 1) % n, so the last edge is the closing edge.
 */

export type Pt = [number, number];

export const MIN_VERTICES = 3;
/** What the server accepts. Older fences can have 65..500 points: they are shown whole, read-only. */
export const SERVER_MAX_VERTICES = 500;
/** What the collar holds. A fence the user draws or edits must fit in this. */
export const COLLAR_MAX_VERTICES = 64;
/** 1 degree in 1e-7 degrees (collar bounding-box side limit per axis). */
export const MAX_EXTENT_E7 = 10_000_000;
/** The collar stores its anchor (bbox centre) latitude, |lat| <= 85 degrees. */
export const MAX_ANCHOR_LAT_E7 = 850_000_000;

export type Profile =
  /** Everything the collar needs: 3..64 points, E7 duplicates, bbox <= 1 degree, anchor latitude. */
  | 'collar'
  /** Only what the server checks: 3..500 points, exact-float duplicates, no size limit. */
  | 'server';

export type ProblemCode =
  | 'TOO_FEW_POINTS'
  | 'TOO_MANY_POINTS'
  | 'BAD_COORDINATE'
  | 'OUT_OF_RANGE'
  | 'DUPLICATE_POINT'
  | 'ZERO_AREA'
  | 'SELF_INTERSECTION'
  | 'EXTENT_TOO_LARGE'
  | 'ANCHOR_LATITUDE';

export interface Problem {
  code: ProblemCode;
  /** 0-based point indexes involved (duplicates: both points). */
  points?: number[];
  /** 0-based edge indexes involved (self-intersection: the two crossing edges). */
  edges?: number[];
}

/** Degrees to integer 1e-7 degrees, same rounding as ringToE7 in the server's polygon-simplify.ts. */
export const toE7 = (deg: number): number => Math.round(deg * 1e7);

/** Snap a point to the 1e-7 grid the collar uses, so duplicates and drags are decided on what is stored. */
export function snapPoint(p: Pt): Pt {
  return [toE7(p[0]) / 1e7, toE7(p[1]) / 1e7];
}

const cross = (a: Pt, b: Pt, c: Pt) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const sgn = (v: number) => (v > 0 ? 1 : v < 0 ? -1 : 0);
const onSeg = (a: Pt, b: Pt, p: Pt) =>
  Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) &&
  Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]);

/** True when closed segments ab and cd share at least one point (touching and collinear overlap count). */
export function segmentsShareAPoint(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const d1 = cross(a, b, c);
  const d2 = cross(a, b, d);
  const d3 = cross(c, d, a);
  const d4 = cross(c, d, b);
  if (sgn(d1) * sgn(d2) < 0 && sgn(d3) * sgn(d4) < 0) return true;
  if (d1 === 0 && onSeg(a, b, c)) return true;
  if (d2 === 0 && onSeg(a, b, d)) return true;
  if (d3 === 0 && onSeg(c, d, a)) return true;
  if (d4 === 0 && onSeg(c, d, b)) return true;
  return false;
}

/** Twice the signed area (shoelace) relative to the first point; > 0 means counter-clockwise. */
export function signedArea2(p: Pt[]): number {
  let s = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    const a = p[i];
    const b = p[(i + 1) % n];
    s += (a[0] - p[0][0]) * (b[1] - p[0][1]) - (b[0] - p[0][0]) * (a[1] - p[0][1]);
  }
  return s;
}

function isCoord(p: unknown): p is Pt {
  return Array.isArray(p) && p.length >= 2 && typeof p[0] === 'number' && typeof p[1] === 'number' &&
    Number.isFinite(p[0]) && Number.isFinite(p[1]);
}

/**
 * Every problem of an open ring, in a stable order. Empty array = accepted by `profile`.
 * 'collar' works on the E7 grid like the collar does; 'server' on the raw floats like the server.
 */
export function validateOpenRing(open: ReadonlyArray<unknown>, profile: Profile = 'collar'): Problem[] {
  const out: Problem[] = [];
  const n = open.length;
  const max = profile === 'collar' ? COLLAR_MAX_VERTICES : SERVER_MAX_VERTICES;
  if (n < MIN_VERTICES) out.push({ code: 'TOO_FEW_POINTS' });
  if (n > max) out.push({ code: 'TOO_MANY_POINTS' });
  const bad: number[] = [];
  open.forEach((p, i) => { if (!isCoord(p)) bad.push(i); });
  if (bad.length) return [...out, { code: 'BAD_COORDINATE', points: bad }];
  const raw = open as Pt[];
  const range: number[] = [];
  raw.forEach((p, i) => { if (Math.abs(p[0]) > 180 || Math.abs(p[1]) > 90) range.push(i); });
  if (range.length) return [...out, { code: 'OUT_OF_RANGE', points: range }];
  if (n === 0) return out;

  // The collar judges the stored (E7) values; the server judges what was sent.
  const g: Pt[] = profile === 'collar' ? raw.map((p) => [toE7(p[0]), toE7(p[1])] as Pt) : raw;

  let minX = g[0][0], maxX = g[0][0], minY = g[0][1], maxY = g[0][1];
  for (const p of g) {
    minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]);
    minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]);
  }
  let extentBad = false;
  if (profile === 'collar') {
    if (maxX - minX > MAX_EXTENT_E7 || maxY - minY > MAX_EXTENT_E7) {
      out.push({ code: 'EXTENT_TOO_LARGE' });
      extentBad = true;
    }
    if (Math.abs(Math.trunc((minY + maxY) / 2)) > MAX_ANCHOR_LAT_E7) out.push({ code: 'ANCHOR_LATITUDE' });
  }

  const seen = new Map<string, number>();
  g.forEach((p, i) => {
    const k = `${p[0]},${p[1]}`;
    const first = seen.get(k);
    if (first !== undefined) { out.push({ code: 'DUPLICATE_POINT', points: [first, i] }); } else seen.set(k, i);
  });

  if (n < MIN_VERTICES) return out;
  if (!extentBad && signedArea2(g) === 0) out.push({ code: 'ZERO_AREA' });

  // With a rejected extent the E7 products may leave the exact-integer range: the fence is refused anyway.
  if (!extentBad) {
    for (let i = 0; i < n; i++) {
      const a = g[i], b = g[(i + 1) % n];
      for (let j = i + 1; j < n; j++) {
        if (j === i + 1 || (i === 0 && j === n - 1)) continue; // neighbours share a vertex by construction
        if (segmentsShareAPoint(a, b, g[j], g[(j + 1) % n])) out.push({ code: 'SELF_INTERSECTION', edges: [i, j] });
      }
    }
  }
  return out;
}

/** GeoJSON closed ring [[lng,lat]...] to an open ring. Null when it is not closed exactly or not coordinates. */
export function openFromClosed(ring: ReadonlyArray<unknown>): Pt[] | null {
  if (!Array.isArray(ring) || ring.length < 2) return null;
  if (!ring.every(isCoord)) return null;
  const r = ring as Pt[];
  const f = r[0], l = r[r.length - 1];
  if (f[0] !== l[0] || f[1] !== l[1]) return null;
  return r.slice(0, -1).map((p) => [p[0], p[1]] as Pt);
}

/** Open ring to a GeoJSON closed ring: first point repeated exactly once at the end. Input is not modified. */
export function closeRing(open: ReadonlyArray<Pt>): Pt[] {
  const r = open.map((p) => [p[0], p[1]] as Pt);
  if (r.length) r.push([open[0][0], open[0][1]]);
  return r;
}

/** Same ring, counter-clockwise (the collar's winding). Input is not modified. */
export function normaliseWinding(open: ReadonlyArray<Pt>): Pt[] {
  const r = open.map((p) => [p[0], p[1]] as Pt);
  return signedArea2(r) < 0 ? r.reverse() : r;
}

/** A GeoJSON Polygon with exactly one closed ring, snapped to the E7 grid, counter-clockwise. */
export function toPolygon(open: ReadonlyArray<Pt>): { type: 'Polygon'; coordinates: Pt[][] } {
  return { type: 'Polygon', coordinates: [closeRing(normaliseWinding(open.map(snapPoint)))] };
}

/** Midpoints of every edge including the closing one; `edge` is the index to insert after. */
export function edgeMidpoints(open: ReadonlyArray<Pt>): Array<{ edge: number; point: Pt }> {
  const n = open.length;
  if (n < 2) return [];
  const res: Array<{ edge: number; point: Pt }> = [];
  for (let i = 0; i < n; i++) {
    if (n === 2 && i === 1) break; // two points make one edge, not two
    const a = open[i], b = open[(i + 1) % n];
    res.push({ edge: i, point: snapPoint([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]) });
  }
  return res;
}

/** Point strictly inside or on the border of the ring (even-odd, border counts as inside). */
export function pointInRing(p: Pt, ring: Pt[]): boolean {
  let inside = false;
  const n = ring.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = ring[i], b = ring[j];
    if (cross(a, b, p) === 0 && onSeg(a, b, p)) return true;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/**
 * Indexes of the other fences that overlap this one (borders cross or touch, or one lies inside the other).
 * A WARNING for the UI, not a validation failure: neighbouring pens may overlap.
 */
export function overlappingFences(open: ReadonlyArray<Pt>, others: ReadonlyArray<ReadonlyArray<Pt>>): number[] {
  const res: number[] = [];
  const a = open as Pt[];
  if (a.length < MIN_VERTICES) return res;
  others.forEach((o, idx) => {
    const b = o as Pt[];
    if (b.length < MIN_VERTICES) return;
    let hit = pointInRing(a[0], b) || pointInRing(b[0], a);
    for (let i = 0; i < a.length && !hit; i++) {
      for (let j = 0; j < b.length && !hit; j++) {
        if (segmentsShareAPoint(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) hit = true;
      }
    }
    if (hit) res.push(idx);
  });
  return res;
}

const M_PER_DEG = 111_320;

/**
 * The edge of an open ring that lies nearest to `p` (the crosshair), with the foot of the perpendicular on it and the distance in metres.
 * Used by "Поставить точку": from 3 points on the new point goes INTO the nearest edge (`insertOnEdge(state, edge, p)`).
 * Planar around p (longitude scaled by cos latitude): a pen is small. Edge i runs from point i to point (i + 1) % n; with 3+ points the
 * closing edge n-1 counts. Ties go to the lower index. null for fewer than 2 points.
 */
export function nearestEdge(open: ReadonlyArray<Pt>, p: Pt): { edge: number; foot: Pt; distanceM: number } | null {
  const n = open.length;
  if (n < 2) return null;
  const k = Math.cos((p[1] * Math.PI) / 180);
  const edges = n === 2 ? 1 : n;
  let best: { edge: number; foot: Pt; distanceM: number } | null = null;
  for (let i = 0; i < edges; i++) {
    const a = open[i], b = open[(i + 1) % n];
    const ax = (a[0] - p[0]) * k, ay = a[1] - p[1];
    const bx = (b[0] - p[0]) * k, by = b[1] - p[1];
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    // parameter of the foot on the segment a->b, clamped to the segment
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
    const fx = ax + t * dx, fy = ay + t * dy;
    const d = Math.hypot(fx, fy) * M_PER_DEG;
    if (best === null || d < best.distanceM - 1e-9) best = { edge: i, foot: snapPoint([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]), distanceM: d };
  }
  return best;
}

/** A point put closer than this (metres) to an existing point or lying this close to an edge adds nothing: a duplicate or a collinear point. */
export const TOO_CLOSE_M = 2;

/** why a new point at `p` is refused as useless, or null: 'POINT' = on top of point `index`, 'EDGE' = on the edge `index` (3+ points) */
export function uselessPoint(open: ReadonlyArray<Pt>, p: Pt): { kind: 'POINT' | 'EDGE'; index: number } | null {
  const k = Math.cos((p[1] * Math.PI) / 180);
  for (let i = 0; i < open.length; i++) {
    if (Math.hypot((open[i][0] - p[0]) * k, open[i][1] - p[1]) * M_PER_DEG < TOO_CLOSE_M) return { kind: 'POINT', index: i };
  }
  if (open.length >= 3) {
    const ne = nearestEdge(open, p);
    if (ne && ne.distanceM < TOO_CLOSE_M) return { kind: 'EDGE', index: ne.edge };
  }
  return null;
}

/** The two points a new point would be joined to when it is inserted into `edge` (for the dotted "what will come out" lines). */
export function edgeEnds(open: ReadonlyArray<Pt>, edge: number): [Pt, Pt] | null {
  const n = open.length;
  if (!Number.isInteger(edge) || edge < 0 || edge >= n || n < 2) return null;
  return [open[edge], open[(edge + 1) % n]];
}
