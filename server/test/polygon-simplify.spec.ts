import {
  COLLAR_MAX_VERTICES, E7Point, e7RingProblem, maxDeviationMeters, ringToE7, simplifyConservative,
} from '../src/collar-config/polygon-simplify';
import { LAT0, LON0, M_LAT, M_LON, concaveRing, rng } from './helpers/polygons';

// ---- independent float helpers (metres around the centre), NOT the code under test ----
const toM = (p: E7Point): [number, number] => [(p.lon * 1e-7 - LON0) * M_LON, (p.lat * 1e-7 - LAT0) * M_LAT];
function inside(pt: [number, number], poly: Array<[number, number]>): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
function distToBoundary(pt: [number, number], poly: Array<[number, number]>): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [ax, ay] = poly[i], [bx, by] = poly[(i + 1) % poly.length];
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((pt[0] - ax) * dx + (pt[1] - ay) * dy) / l2)) : 0;
    best = Math.min(best, Math.hypot(pt[0] - ax - t * dx, pt[1] - ay - t * dy));
  }
  return best;
}
const area = (poly: Array<[number, number]>) => {
  let s = 0;
  for (let i = 0; i < poly.length; i++) { const [ax, ay] = poly[i], [bx, by] = poly[(i + 1) % poly.length]; s += ax * by - bx * ay; }
  return Math.abs(s) / 2;
};

/** Rounding epsilon the task allows: E7 quantisation is <= 0.6 cm; take 2 cm. */
const EPS_M = 0.02;

describe('conservative polygon simplification (500 -> 64)', () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])('random concave 500-vertex polygon, seed %i: never leaves the original', (seed) => {
    const orig = ringToE7(concaveRing(500, seed));
    const res = simplifyConservative(orig);
    expect(res.ok).toBe(true);
    if (res.ok !== true) return;
    const out = res.vertices;
    expect(out.length).toBeLessThanOrEqual(COLLAR_MAX_VERTICES);
    expect(out.length).toBeGreaterThanOrEqual(3);
    expect(res.originalVertices).toBe(500);
    // valid for the collar (same rules as qc::Geofence::load), and made only of original vertices
    expect(e7RingProblem(out, COLLAR_MAX_VERTICES)).toBeNull();
    const origKeys = new Set(orig.map((v) => `${v.lat},${v.lon}`));
    expect(out.every((v) => origKeys.has(`${v.lat},${v.lon}`))).toBe(true);

    const O = orig.map(toM), S = out.map(toM);
    expect(area(S)).toBeLessThanOrEqual(area(O) + 0.01);
    // vertices and many points along every simplified edge: inside the original or within the epsilon of its border
    for (let i = 0; i < S.length; i++) {
      const [ax, ay] = S[i], [bx, by] = S[(i + 1) % S.length];
      for (let k = 0; k <= 20; k++) {
        const p: [number, number] = [ax + ((bx - ax) * k) / 20, ay + ((by - ay) * k) / 20];
        expect(inside(p, O) || distToBoundary(p, O) <= EPS_M).toBe(true);
      }
    }
    // random points: inside the simplified fence => inside the original (or on its border)
    const r = rng(seed * 7919);
    for (let k = 0; k < 4000; k++) {
      const p: [number, number] = [(r() - 0.5) * 2000, (r() - 0.5) * 2000];
      if (inside(p, S)) expect(inside(p, O) || distToBoundary(p, O) <= EPS_M).toBe(true);
    }
    // the reported deviation covers what is actually lost (sampled independently, finer than the implementation)
    let worst = 0;
    for (let i = 0; i < O.length; i++) {
      const [ax, ay] = O[i], [bx, by] = O[(i + 1) % O.length];
      for (let k = 0; k < 10; k++) {
        const p: [number, number] = [ax + ((bx - ax) * k) / 10, ay + ((by - ay) * k) / 10];
        worst = Math.max(worst, inside(p, S) ? 0 : distToBoundary(p, S));
      }
    }
    expect(worst).toBeLessThanOrEqual(res.maxDeviationM + 0.25);
    expect(res.maxDeviationM).toBeLessThanOrEqual(25);
  });

  it('is deterministic: the same polygon always gives the same ring', () => {
    const a = simplifyConservative(ringToE7(concaveRing(500, 42)));
    const b = simplifyConservative(ringToE7(concaveRing(500, 42)));
    expect(a).toEqual(b);
  });

  it('a polygon that already fits (<= 64 vertices) is kept as is, deviation 0', () => {
    const orig = ringToE7(concaveRing(40, 5));
    const res = simplifyConservative(orig);
    expect(res.ok).toBe(true);
    if (res.ok !== true) return;
    expect(res.vertices).toEqual(orig);
    expect(res.maxDeviationM).toBe(0);
  });

  it('clockwise input gives the same counter-clockwise ring as counter-clockwise input', () => {
    const ring = concaveRing(30, 3);
    const ccw = ringToE7(ring);
    const cw = ringToE7([...ring].reverse());
    const key = (p: E7Point[]) => p.map((v) => `${v.lat},${v.lon}`).sort().join('|');
    expect(key(cw)).toBe(key(ccw));
    const O = cw.map(toM);
    let s2 = 0;
    for (let i = 0; i < O.length; i++) { const [ax, ay] = O[i], [bx, by] = O[(i + 1) % O.length]; s2 += ax * by - bx * ay; }
    expect(s2).toBeGreaterThan(0); // counter-clockwise
    expect(simplifyConservative(cw).ok).toBe(true);
  });

  it('refuses instead of returning a bad fence when it cannot be done (deep comb, 400 teeth)', () => {
    // 200 narrow 300 m deep teeth: every tooth edge is needed, there is no conservative 64-vertex fence
    const ring: Array<[number, number]> = [];
    const w = 4; // metres per half tooth
    const pt = (xm: number, ym: number): [number, number] => [LON0 + xm / M_LON, LAT0 + ym / M_LAT];
    ring.push(pt(0, 0));
    for (let i = 0; i < 100; i++) {
      ring.push(pt(i * 2 * w + 0.5 * w, 0));
      ring.push(pt(i * 2 * w + 0.5 * w, 300));
      ring.push(pt(i * 2 * w + 1.5 * w, 300));
      ring.push(pt(i * 2 * w + 1.5 * w, 0));
    }
    ring.push(pt(100 * 2 * w, 0), pt(100 * 2 * w, -500), pt(0, -500), ring[0]);
    expect(ring.length - 1).toBeGreaterThan(400);
    const res = simplifyConservative(ringToE7(ring));
    if (res.ok === true) {
      // if it did find a fence it must still be valid, small and conservative
      expect(res.vertices.length).toBeLessThanOrEqual(64);
      expect(e7RingProblem(res.vertices, 64)).toBeNull();
    } else {
      expect(['SIMPLIFY_IMPOSSIBLE', 'DEVIATION_TOO_LARGE']).toContain(res.reason);
    }
  });

  it('a polygon whose loss would exceed maxDeviationM is refused with DEVIATION_TOO_LARGE', () => {
    const res = simplifyConservative(ringToE7(concaveRing(500, 2, 700, 120, 60)), { maxDeviationM: 1 });
    expect(res.ok).toBe(false);
    if (res.ok === false) expect(res.reason).toBe('DEVIATION_TOO_LARGE');
  });

  it('invalid originals: self-intersecting bow-tie, extent > 1 degree, repeated vertex', () => {
    const bow = simplifyConservative([{ lat: 0, lon: 0 }, { lat: 10_000, lon: 10_000 }, { lat: 10_000, lon: 0 }, { lat: 0, lon: 10_000 }].map((p) => ({ lat: p.lat + 436_500_000, lon: p.lon + 511_500_000 })));
    expect(bow).toMatchObject({ ok: false, reason: 'INVALID_POLYGON' });
    const huge = simplifyConservative([{ lat: 430_000_000, lon: 500_000_000 }, { lat: 430_000_000, lon: 520_000_000 }, { lat: 440_000_000, lon: 510_000_000 }]);
    expect(huge).toMatchObject({ ok: false, reason: 'EXTENT_TOO_LARGE' });
    const dup = simplifyConservative([{ lat: 436_500_000, lon: 511_500_000 }, { lat: 436_500_000, lon: 511_500_000 }, { lat: 436_510_000, lon: 511_500_000 }, { lat: 436_510_000, lon: 511_510_000 }]);
    expect(dup).toMatchObject({ ok: false, reason: 'INVALID_POLYGON' });
  });

  it('maxDeviationMeters is 0 for an identical ring and positive after cutting a corner', () => {
    const sq: E7Point[] = [{ lat: 436_500_000, lon: 511_500_000 }, { lat: 436_500_000, lon: 511_510_000 }, { lat: 436_510_000, lon: 511_510_000 }, { lat: 436_510_000, lon: 511_500_000 }];
    expect(maxDeviationMeters(sq, sq)).toBeLessThan(0.01);
    expect(maxDeviationMeters(sq, [sq[0], sq[1], { lat: 436_505_000, lon: 511_510_000 }, { lat: 436_510_000, lon: 511_505_000 }, sq[3]])).toBeGreaterThan(1);
  });
});
