// Deterministic polygon generators shared by the hardware-v1 tests.
/** Deterministic PRNG (mulberry32). */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const LAT0 = 43.65, LON0 = 51.15;
export const M_LAT = 111194.9266;
export const M_LON = M_LAT * Math.cos((LAT0 * Math.PI) / 180);

/** Star-shaped concave polygon with n vertices: 3 lobes of +-lobeM plus per-vertex jitter. GeoJSON closed ring. */
export function concaveRing(n: number, seed: number, baseM = 700, lobeM = 120, jitterM = 5): Array<[number, number]> {
  const r = rng(seed);
  const phase = r() * Math.PI * 2;
  const ring: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    const rad = baseM + lobeM * Math.sin(3 * a + phase) + 40 * Math.sin(7 * a + 2 * phase) + (r() - 0.5) * 2 * jitterM;
    ring.push([LON0 + (rad * Math.cos(a)) / M_LON, LAT0 + (rad * Math.sin(a)) / M_LAT]);
  }
  ring.push(ring[0]);
  return ring;
}

