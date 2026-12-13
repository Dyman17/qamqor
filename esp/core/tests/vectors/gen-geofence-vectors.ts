/**
 * Generates geofence-vectors.json from the SERVER's real functions (GeofenceService.evaluateLocation,
 * which uses polygonProblem / isPointInPolygon / distanceToPolygonEdgeMeters). Nothing is re-implemented here.
 *
 * Run from the server/ directory:
 *   TS_NODE_TRANSPILE_ONLY=1 TS_NODE_PROJECT=tsconfig.json DATABASE_URL=postgresql://x:x@127.0.0.1:1/none \
 *   DIRECT_URL=postgresql://x:x@127.0.0.1:1/none node -r ts-node/register -r tsconfig-paths/register \
 *   ../esp/core/tests/vectors/gen-geofence-vectors.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { GeofenceService } from '../../../../server/src/geofences/geofence.service';

const svc = new GeofenceService(null as any);

function rng(seed: number) {   // mulberry32, deterministic
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const r7 = (v: number) => Math.round(v * 1e7) / 1e7;   // exact multiples of 1e-7 deg (C++ uses int32 E7)
const M_PER_DEG = (Math.PI / 180) * 6371000;

type Ring = [number, number][];   // [lon, lat]

function local(lat0: number, lon0: number, pts: [number, number][]): Ring {   // pts in metres (east, north)
  const k = Math.cos((lat0 * Math.PI) / 180);
  const ring = pts.map(([e, n]) => [r7(lon0 + e / (M_PER_DEG * k)), r7(lat0 + n / M_PER_DEG)] as [number, number]);
  ring.push([ring[0][0], ring[0][1]]);
  return ring;
}
function circle(lat0: number, lon0: number, rad: number, n: number, jitter = 0, seed = 1): Ring {
  const rnd = rng(seed);
  const pts: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    const r = rad * (1 + jitter * (rnd() - 0.5));
    pts.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  return local(lat0, lon0, pts);
}
function star(lat0: number, lon0: number, rOut: number, rIn: number, spikes: number): Ring {
  const pts: [number, number][] = [];
  for (let i = 0; i < spikes * 2; i++) {
    const a = (Math.PI * i) / spikes;
    const r = i % 2 === 0 ? rOut : rIn;
    pts.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  return local(lat0, lon0, pts);
}

const polys: { name: string; lat0: number; lon0: number; ring: Ring }[] = [
  { name: 'rect-aktau-600x400', lat0: 43.65, lon0: 51.15, ring: local(43.65, 51.15, [[-300, -200], [300, -200], [300, 200], [-300, 200]]) },
  { name: 'L-concave-astana', lat0: 51.17, lon0: 71.45, ring: local(51.17, 71.45, [[0, 0], [800, 0], [800, 300], [300, 300], [300, 900], [0, 900]]) },
  { name: 'comb-concave-uralsk', lat0: 51.2, lon0: 51.4, ring: local(51.2, 51.4, [[0, 0], [900, 0], [900, 500], [700, 500], [700, 150], [550, 150], [550, 500], [350, 500], [350, 150], [200, 150], [200, 500], [0, 500]]) },
  { name: 'star-concave-almaty', lat0: 43.24, lon0: 76.9, ring: star(43.24, 76.9, 700, 260, 7) },
  { name: 'strip-petropavlovsk-1200x80', lat0: 54.87, lon0: 69.15, ring: local(54.87, 69.15, [[-600, -40], [600, -40], [600, 40], [-600, 40]]) },
  { name: 'circle64-kostanay', lat0: 53.2, lon0: 63.6, ring: circle(53.2, 63.6, 800, 64, 0.06, 7) },
  { name: 'triangle-aktau-south', lat0: 43.6, lon0: 51.2, ring: local(43.6, 51.2, [[0, 0], [1500, 100], [400, 1100]]) },
];
const invalid: { name: string; lat0: number; lon0: number; ring: Ring }[] = [
  { name: 'INVALID-bowtie', lat0: 43.65, lon0: 51.15, ring: local(43.65, 51.15, [[0, 0], [400, 400], [400, 0], [0, 400]]) },
  { name: 'INVALID-two-vertices', lat0: 43.65, lon0: 51.15, ring: [[51.15, 43.65], [51.151, 43.651], [51.15, 43.65]] },
  { name: 'INVALID-repeated-vertex', lat0: 43.65, lon0: 51.15, ring: (() => { const r = local(43.65, 51.15, [[0, 0], [300, 0], [300, 300], [0, 300]]); r.splice(2, 0, r[1]); return r; })() },
  { name: 'INVALID-zero-area', lat0: 43.65, lon0: 51.15, ring: [[51.15, 43.65], [51.151, 43.65], [51.152, 43.65], [51.15, 43.65]] },
];
// valid on the server (limit 500) but above the collar limit of 64: documented divergence
const over64 = { name: 'DIVERGENCE-65-vertices', lat0: 51.5, lon0: 60.0, ring: circle(51.5, 60.0, 600, 65) };

const asPoly = (ring: Ring) => ({ type: 'Polygon', coordinates: [ring] });
const OFFSETS = [60, 23, 20.3, 19.7, 18, 12, 5.3, 4.7, 2, 0.3, -0.3, -2, -50, -99.7, -100.3, -150];

function signedArea(ring: Ring): number {
  let s = 0;
  for (let i = 0; i < ring.length - 1; i++) s += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return s / 2;
}

const rnd = rng(20261214);
const points: any[] = [];
function addPoint(pi: number, p: { lat0: number; lon0: number; ring: Ring }, lat: number, lon: number, accuracy: number, speed: number | undefined) {
  lat = r7(lat); lon = r7(lon);
  const e = svc.evaluateLocation({ latitude: lat, longitude: lon, accuracy, speed }, asPoly(p.ring));
  points.push({
    poly: pi, lat, lon, accuracy, speed: speed === undefined ? null : speed,
    expected: { zone: e.zone, status: e.status, distanceMeters: e.distanceMeters, reason: e.reason },
  });
}

polys.forEach((p, pi) => {
  const ring = p.ring;
  const ccw = signedArea(ring) > 0;
  const k = Math.cos((p.lat0 * Math.PI) / 180);
  const edges = ring.length - 1;
  for (const off of OFFSETS) {
    for (let rep = 0; rep < 2; rep++) {
      const i = Math.floor(rnd() * edges);
      const t = 0.15 + 0.7 * rnd();
      const [x1, y1] = [ring[i][0], ring[i][1]], [x2, y2] = [ring[i + 1][0], ring[i + 1][1]];
      const mx = x1 + t * (x2 - x1), my = y1 + t * (y2 - y1);
      const ex = (x2 - x1) * M_PER_DEG * k, ey = (y2 - y1) * M_PER_DEG;
      const len = Math.hypot(ex, ey);
      let nx = -ey / len, ny = ex / len;           // left normal
      if (!ccw) { nx = -nx; ny = -ny; }             // make it point inward
      const lat = my + (ny * off) / M_PER_DEG, lon = mx + (nx * off) / (M_PER_DEG * k);
      addPoint(pi, p, lat, lon, 3 + rnd() * 7, rep === 0 ? 0 : 4);
    }
  }
  // random scatter, accuracy edge cases and speed cases
  for (let j = 0; j < 6; j++) {
    const v = ring[Math.floor(rnd() * edges)];
    addPoint(pi, p, v[1] + (rnd() - 0.5) * 0.004, v[0] + (rnd() - 0.5) * 0.006, 2 + rnd() * 20, rnd() * 8);
  }
  const c = ring[0];
  addPoint(pi, p, c[1] + 0.0004, c[0] + 0.0004, 35, 0);        // accuracy exactly 35: reliable
  addPoint(pi, p, c[1] + 0.0004, c[0] + 0.0004, 35.5, 0);      // > 35: UNKNOWN
  addPoint(pi, p, c[1] - 0.0007, c[0] - 0.0007, 8, 20);        // fast, probably outside: ESCAPE by speed
  addPoint(pi, p, (ring[0][1] + ring[2][1]) / 2, (ring[0][0] + ring[2][0]) / 2, 8, 25); // fast, maybe inside
});
const nValid = points.length;
invalid.forEach((p, i) => {
  const pi = polys.length + i;
  for (let j = 0; j < 4; j++) addPoint(pi, p, p.lat0 + 0.0002 * j, p.lon0 + 0.0002 * j, 5, 0);
});
const divIdx = polys.length + invalid.length;
for (let j = 0; j < 4; j++) addPoint(divIdx, over64, over64.lat0 + 0.0001 * j, over64.lon0 + 0.0001 * j, 5, 0);

const all = [...polys, ...invalid, over64];
const out = {
  generatedBy: 'esp/core/tests/vectors/gen-geofence-vectors.ts from server GeofenceService.evaluateLocation (real code, not re-implemented)',
  note: 'zone thresholds: inside >20 GREEN, >5 YELLOW, else ORANGE; outside RED, >100 m or speed>15 km/h ESCAPE; accuracy>35 UNKNOWN. Distances rounded to 0.1 m by the server.',
  polygons: all.map((p) => ({
    name: p.name, ring: p.ring, vertices: p.ring.length - 1,
    serverValid: p.name.startsWith('INVALID') ? false : true,
    collarValid: !(p.name.startsWith('INVALID') || p.name.startsWith('DIVERGENCE')),
  })),
  points,
};
fs.writeFileSync(path.join(__dirname, 'geofence-vectors.json'), JSON.stringify(out, null, 1) + '\n');
const zc: Record<string, number> = {};
points.slice(0, nValid).forEach((p) => (zc[p.expected.zone] = (zc[p.expected.zone] || 0) + 1));
console.log('points', points.length, 'valid-poly points', nValid, zc);
for (const thr of [0, 5, 20, 100]) {
  console.log('within 1 m of', thr, points.filter((p) => p.expected.distanceMeters !== null && Math.abs(p.expected.distanceMeters - thr) <= 1).length);
}
