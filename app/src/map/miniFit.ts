// The mini-map of a profile / an alert (system.md section 5): the pen and the animal always whole with a 16 margin, and free of the
// "На карте" button in the lower right corner. A pure fit over the same projection the big scheme uses.
import { buildProjection, project } from '../screens/mapGeometry.ts';

export interface LatLng {
  lat: number;
  lng: number;
}
export interface MiniBox {
  w: number;
  h: number;
}
export interface MiniResult {
  /** the screen point of each input point, in the same order */
  xy: { x: number; y: number }[];
}
export const MINI_PAD = 16;
/** half of the largest marker (40): a marker is a shape, not a point, so its edge must stay inside the margin too */
const MARKER_HALF = 20;

/**
 * Fits `points` (a pen ring and the animal) into `box`. `avoid` is the corner the button covers (right, bottom, width, height in dp).
 * When the first fit puts anything under the button, the whole picture is fitted again into the part above it.
 */
export function fitMini(points: readonly LatLng[], box: MiniBox, avoid: { right: number; bottom: number; w: number; h: number }): MiniResult | null {
  if (points.length === 0 || !(box.w > 0) || !(box.h > 0)) return null;
  const b = {
    minLat: Math.min(...points.map((p) => p.lat)),
    maxLat: Math.max(...points.map((p) => p.lat)),
    minLng: Math.min(...points.map((p) => p.lng)),
    maxLng: Math.max(...points.map((p) => p.lng)),
  };
  const attempt = (h: number): MiniResult | null => {
    const proj = buildProjection(b, { w: box.w, top: 0, h }, MINI_PAD + MARKER_HALF / 2);
    if (!proj) return null;
    const xy = points.map((p) => project(proj, p.lat, p.lng));
    // the projection centres its (padded) span box; a span of ~zero (one animal, no pen) leaves the point off the middle: centre what is drawn
    const dx = box.w / 2 - (Math.min(...xy.map((p) => p.x)) + Math.max(...xy.map((p) => p.x))) / 2;
    const dy = h / 2 - (Math.min(...xy.map((p) => p.y)) + Math.max(...xy.map((p) => p.y))) / 2;
    return { xy: xy.map((p) => ({ x: p.x + dx, y: p.y + dy })) };
  };
  const hits = (r: MiniResult) => {
    const left = box.w - avoid.right - avoid.w;
    const top = box.h - avoid.bottom - avoid.h;
    return r.xy.some((p) => p.x + MARKER_HALF > left && p.y + MARKER_HALF > top);
  };
  const first = attempt(box.h);
  if (first && !hits(first)) return first;
  const above = attempt(Math.max(1, box.h - avoid.bottom - avoid.h));
  return above ?? first;
}
