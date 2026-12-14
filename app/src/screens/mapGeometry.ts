// Map projection and tap -> coordinate conversion, pure (no React Native): node --test runs the code MapScreen uses.
// A projection exists only when the drawing area is big enough to place things in; without one nothing is converted, so a
// degenerate area can never turn a tap into a huge latitude (it once produced -6.8e10 at 640x280).

export interface Bounds {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}
export interface Proj {
  minLng: number;
  maxLat: number;
  kx: number;
  k: number;
  offX: number;
  offY: number;
}
/** the part of the canvas where things are drawn: x in [0, w], y in [top, top + h] */
export interface Area {
  w: number;
  top: number;
  h: number;
}

/** the least drawable size, after the padding, in dp */
export const MIN_DRAW = 48;

const fin = (...n: number[]) => n.every((v) => Number.isFinite(v));

export function buildProjection(b: Bounds, area: Area, pad: number): Proj | null {
  if (!fin(b.minLat, b.maxLat, b.minLng, b.maxLng, area.w, area.top, area.h, pad)) return null;
  if (area.w - 2 * pad < MIN_DRAW || area.h - 2 * pad < MIN_DRAW) return null;
  const kx = Math.cos((((b.minLat + b.maxLat) / 2) * Math.PI) / 180);
  const spanX = Math.max((b.maxLng - b.minLng) * kx, 1e-5);
  const spanY = Math.max(b.maxLat - b.minLat, 1e-5);
  const k = Math.min((area.w - 2 * pad) / spanX, (area.h - 2 * pad) / spanY);
  if (!(k > 0) || !Number.isFinite(k) || !(kx > 0)) return null;
  return { minLng: b.minLng, maxLat: b.maxLat, kx, k, offX: (area.w - spanX * k) / 2, offY: area.top + (area.h - spanY * k) / 2 };
}

export const project = (p: Proj, lat: number, lng: number) => ({
  x: p.offX + (lng - p.minLng) * p.kx * p.k,
  y: p.offY + (p.maxLat - lat) * p.k,
});

/** the coordinates under a point of the canvas, or null when the point is not a place the map can speak for */
export function unprojectSafe(p: Proj | null, area: Area, x: number, y: number): { lat: number; lng: number } | null {
  if (!p || !fin(x, y)) return null;
  if (x < 0 || x > area.w || y < area.top || y > area.top + area.h) return null; // under the sheet / the top bar / outside
  const lat = p.maxLat - (y - p.offY) / p.k;
  const lng = p.minLng + (x - p.offX) / (p.kx * p.k);
  if (!fin(lat, lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}
