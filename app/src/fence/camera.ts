// The camera of the fence editor map: where the view is and how a coordinate becomes a pixel and back. Web Mercator with a 512 px tile
// (what MapLibre uses), no rotation and no tilt, so the same maths places the drawing over the native map and over the plain scheme. Pure.
import type { Pt } from './geometry.ts';

export interface Cam {
  /** the middle of the view, [lng, lat] */
  center: Pt;
  zoom: number;
  w: number;
  h: number;
}

export const MIN_ZOOM = 3;
export const MAX_ZOOM = 20;
const TILE = 512;
const MAX_LAT = 85.0511;

export const clampZoom = (z: number): number => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
const worldSize = (zoom: number) => TILE * Math.pow(2, zoom);
const mx = (lng: number, zoom: number) => ((lng + 180) / 360) * worldSize(zoom);
const my = (lat: number, zoom: number) => {
  const s = Math.sin((Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * Math.PI) / 180);
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * worldSize(zoom);
};

/** a coordinate to a pixel of the view */
export function toPx(cam: Cam, p: Pt): { x: number; y: number } {
  return { x: cam.w / 2 + mx(p[0], cam.zoom) - mx(cam.center[0], cam.zoom), y: cam.h / 2 + my(p[1], cam.zoom) - my(cam.center[1], cam.zoom) };
}

/** a pixel of the view to a coordinate; null when the result is not a coordinate */
export function fromPx(cam: Cam, x: number, y: number): Pt | null {
  const size = worldSize(cam.zoom);
  const wx = mx(cam.center[0], cam.zoom) + (x - cam.w / 2);
  const wy = my(cam.center[1], cam.zoom) + (y - cam.h / 2);
  const lng = (wx / size) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * wy) / size;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return Number.isFinite(lng) && Number.isFinite(lat) && Math.abs(lng) <= 180 && Math.abs(lat) <= 90 ? [lng, lat] : null;
}

/** the view moved so that a drag of (dx, dy) pixels follows the finger */
export function panned(cam: Cam, dx: number, dy: number): Cam {
  const c = fromPx(cam, cam.w / 2 - dx, cam.h / 2 - dy);
  return c ? { ...cam, center: c } : cam;
}

/** the view that holds all points with `pad` pixels around; one point (or none) gives a close view of it (or the fallback) */
export function fitCam(points: ReadonlyArray<Pt>, w: number, h: number, pad: number, fallback: Pt, maxZoom = 18): Cam {
  const pts = points.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (pts.length === 0) return { center: fallback, zoom: 15, w, h };
  const minLng = Math.min(...pts.map((p) => p[0]));
  const maxLng = Math.max(...pts.map((p) => p[0]));
  const minLat = Math.min(...pts.map((p) => p[1]));
  const maxLat = Math.max(...pts.map((p) => p[1]));
  const center: Pt = [(minLng + maxLng) / 2, (minLat + maxLat) / 2];
  const aw = Math.max(1, w - 2 * pad);
  const ah = Math.max(1, h - 2 * pad);
  const spanX = mx(maxLng, 0) - mx(minLng, 0);
  const spanY = my(minLat, 0) - my(maxLat, 0);
  if (spanX < 1e-9 && spanY < 1e-9) return { center, zoom: clampZoom(Math.min(17, maxZoom)), w, h };
  const zx = spanX > 1e-9 ? Math.log2(aw / spanX) : Infinity;
  const zy = spanY > 1e-9 ? Math.log2(ah / spanY) : Infinity;
  return { center, zoom: clampZoom(Math.min(zx, zy, maxZoom)), w, h };
}
