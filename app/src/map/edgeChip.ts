// Where the edge chip of an animal that is off the map goes. Pure: web mercator (MapLibre: 512 px tiles), the camera centre sits in the middle of the area
// the covers leave free (the native map keeps contentInset), so the chip is placed from that centre toward the animal, on the border of that area.
import { formatNumber } from '../i18n/format.ts';

export interface Cam { center: [number, number]; zoom: number }
export interface Box { w: number; h: number }
export interface Insets { top: number; right: number; bottom: number; left: number }

const rad = Math.PI / 180;
const mercX = (lng: number) => (lng + 180) / 360;
const mercY = (lat: number) => 0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * rad) / 2)) / (2 * Math.PI);

/** the free area of the map: the box minus what covers it */
export const freeRect = (box: Box, i: Insets) => ({ l: i.left, t: i.top, r: box.w - i.right, b: box.h - i.bottom });

/** where a coordinate is on the screen (dp, from the top left of the box) for this camera */
export function toScreen(cam: Cam, box: Box, insets: Insets, lng: number, lat: number): { x: number; y: number } {
  const r = freeRect(box, insets);
  const scale = 512 * 2 ** cam.zoom;
  return { x: (r.l + r.r) / 2 + (mercX(lng) - mercX(cam.center[0])) * scale, y: (r.t + r.b) / 2 + (mercY(lat) - mercY(cam.center[1])) * scale };
}

export interface ChipPlace { x: number; y: number; angleDeg: number }

/** null when the animal is on the free area (no chip needed); otherwise the CENTRE of the chip on the border of the free area, shrunk by half the chip
 *  and a margin, and the angle of the arrow (0 = up, clockwise) toward the animal */
export function edgeChip(cam: Cam, box: Box, insets: Insets, target: [number, number], chip: { w: number; h: number }, margin = 8): ChipPlace | null {
  const r = freeRect(box, insets);
  if (!(r.r > r.l) || !(r.b > r.t)) return null;
  const p = toScreen(cam, box, insets, target[0], target[1]);
  if (p.x >= r.l && p.x <= r.r && p.y >= r.t && p.y <= r.b) return null;
  const cx = (r.l + r.r) / 2, cy = (r.t + r.b) / 2;
  const dx = p.x - cx, dy = p.y - cy;
  const hw = Math.max(1, (r.r - r.l) / 2 - chip.w / 2 - margin), hh = Math.max(1, (r.b - r.t) / 2 - chip.h / 2 - margin);
  const t = Math.min(hw / Math.abs(dx || 1e-9), hh / Math.abs(dy || 1e-9));
  const angleDeg = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;
  return { x: cx + dx * t, y: cy + dy * t, angleDeg };
}

/** "850 м", "1,2 км" (a comma, as the rest of the app writes decimals) */
export function distanceText(m: number, unitM: string, unitKm: string): string {
  if (m < 1000) return `${Math.max(100, Math.round(m / 100) * 100)} ${unitM}`;
  return `${formatNumber(m / 1000, { minFrac: 1, maxFrac: 1 })} ${unitKm}`;
}
