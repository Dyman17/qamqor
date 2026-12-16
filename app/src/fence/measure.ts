// What the farmer wants to know while drawing a border: how big the pen is and how long the next side is. Computed on the phone from the points on the screen
// (a flat local frame around the pen: a pen is metres to a few km across, exact enough for hectares and metres). Pure.
import { formatNumber } from '../i18n/format.ts';
import type { TFn } from '../i18n/types';
import type { Pt } from './geometry.ts';

const M_PER_DEG_LAT = 110_540;
const M_PER_DEG_LNG = 111_320;
const ok = (p: Pt | undefined | null): p is Pt => !!p && Number.isFinite(p[0]) && Number.isFinite(p[1]);

/** the area of a simple polygon in square metres (shoelace in metres around the mean latitude); 0 for fewer than 3 valid points */
export function ringAreaM2(points: readonly Pt[]): number {
  const pts = points.filter(ok);
  if (pts.length < 3 || pts.length !== points.length) return 0;
  const lat0 = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const kx = M_PER_DEG_LNG * Math.cos((lat0 * Math.PI) / 180);
  const xy = pts.map((p) => ({ x: (p[0] - pts[0][0]) * kx, y: (p[1] - pts[0][1]) * M_PER_DEG_LAT }));
  let s = 0;
  for (let i = 0; i < xy.length; i++) {
    const a = xy[i], b = xy[(i + 1) % xy.length];
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

/** the length of the straight side between two points in metres (a flat local frame) */
export function sideM(a: Pt, b: Pt): number {
  if (!ok(a) || !ok(b)) return NaN;
  const kx = M_PER_DEG_LNG * Math.cos((((a[1] + b[1]) / 2) * Math.PI) / 180);
  return Math.hypot((b[0] - a[0]) * kx, (b[1] - a[1]) * M_PER_DEG_LAT);
}

/** hectares with a decimal comma ("40,0 га"); a pen under 0,1 ha in square metres, to ten ("850 м²") */
export function areaText(m2: number, unitHa: string, unitM2: string): string {
  if (!Number.isFinite(m2) || m2 <= 0) return '';
  if (m2 < 1000) return `${Math.max(10, Math.round(m2 / 10) * 10)}\u00A0${unitM2}`;
  return `${formatNumber(m2 / 10_000, { minFrac: 1, maxFrac: 1 })}\u00A0${unitHa}`;
}

/** "84 м" below a kilometre (whole metres), "1,3 км" from a kilometre */
export function lengthText(m: number, unitM: string, unitKm: string): string {
  if (!Number.isFinite(m) || m < 0) return '';
  if (m < 995) return `${Math.max(1, Math.round(m))}\u00A0${unitM}`;
  return `${formatNumber(m / 1000, { minFrac: 1, maxFrac: 1 })}\u00A0${unitKm}`;
}

/** a side shorter than this is not said: the crosshair is still on the point just placed, the number would be noise until the map is moved */
export const MIN_SIDE_M = 5;

/** the two figures under the editor map: the area of the border so far (3 points or more) and the length of the side the dashed line shows (last point to the crosshair) */
export function measureTexts(points: readonly Pt[], center: Pt | null, t: TFn): { area: string | null; side: string | null } {
  const area = points.length >= 3 ? areaText(ringAreaM2(points), t('fe.unit.ha'), t('fe.unit.m2')) : '';
  const last = points[points.length - 1];
  const len = last && center ? sideM(last, center) : NaN;
  const side = len >= MIN_SIDE_M ? lengthText(len, t('map.far.m'), t('map.far.km')) : '';
  return { area: area || null, side: side || null };
}
