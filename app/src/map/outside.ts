// Where an animal that is OUT of its pen stands relative to it: the distance to the nearest point of the pen's border and the side of the pen it is on.
// Pure (no map, no React): computed on the phone from the last position and the pen's own ring, it is not new data. The 8 sectors are the same as the motion
// estimate's (services/motionEstimate.compassOf).
import { bearingDeg, compassOf, type Compass } from '../services/motionEstimate.ts';
import { formatNumber } from '../i18n/format.ts';
import type { Confidence } from './types.ts';

export interface LatLng { lat: number; lng: number }
export interface RingFence { id: string; ring: readonly LatLng[] }
export interface OutsideInfo {
  /** metres from the position to the nearest point of the pen's border */
  distanceM: number;
  /** the side of the pen the animal is on (the direction from the nearest point of the border to the animal) */
  dir: Compass;
  /** the pen the figures are about */
  fenceId: string;
}

const M_PER_DEG_LAT = 110_540;
const M_PER_DEG_LNG = 111_320;
const finite = (p: LatLng | undefined | null): p is LatLng => !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng);

/** the ring without its closing duplicate; fewer than 3 valid corners = not a pen */
function corners(ring: readonly LatLng[]): LatLng[] | null {
  if (!Array.isArray(ring) || ring.some((p) => !finite(p))) return null;
  const c = [...ring];
  if (c.length > 1 && c[0].lat === c[c.length - 1].lat && c[0].lng === c[c.length - 1].lng) c.pop();
  return c.length >= 3 ? c : null;
}

/**
 * The nearest point of a ring to `p`, in a local flat frame around p (a pen and its surroundings are a few km: flat is exact enough for tens of metres).
 * `inside` is true when p is inside the ring (the distance is then 0 for the purpose of this module).
 */
export function nearestOnRing(p: LatLng, ring: readonly LatLng[]): { point: LatLng; distanceM: number; inside: boolean } | null {
  const c = corners(ring);
  if (!c || !finite(p)) return null;
  const kx = M_PER_DEG_LNG * Math.cos((p.lat * Math.PI) / 180);
  const xy = c.map((q) => ({ x: (q.lng - p.lng) * kx, y: (q.lat - p.lat) * M_PER_DEG_LAT }));
  let best = { d2: Infinity, x: 0, y: 0 };
  let inside = false;
  for (let i = 0; i < xy.length; i++) {
    const a = xy[i];
    const b = xy[(i + 1) % xy.length];
    // ray casting from the origin (p) for the inside test
    if ((a.y > 0) !== (b.y > 0) && (a.x + ((0 - a.y) * (b.x - a.x)) / (b.y - a.y)) > 0) inside = !inside;
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (-a.x * dx - a.y * dy) / len2));
    const x = a.x + t * dx, y = a.y + t * dy;
    const d2 = x * x + y * y;
    if (d2 < best.d2) best = { d2, x, y };
  }
  return { point: { lat: p.lat + best.y / M_PER_DEG_LAT, lng: p.lng + best.x / kx }, distanceM: Math.sqrt(best.d2), inside };
}

/**
 * How far from its pen an animal stands and on which side. `fences` are the candidate pens (the animal's own pen when it has one, otherwise all of the farm's):
 * the nearest border wins. null when there is no usable pen, or the position is inside one (nothing to say), or the distance is below 1 m.
 */
export function outsideFrom(p: LatLng | null | undefined, fences: readonly RingFence[]): OutsideInfo | null {
  if (!finite(p)) return null;
  let best: { f: RingFence; r: NonNullable<ReturnType<typeof nearestOnRing>> } | null = null;
  for (const f of fences) {
    const r = nearestOnRing(p, f.ring);
    if (!r) continue;
    if (r.inside) return null;
    if (!best || r.distanceM < best.r.distanceM) best = { f, r };
  }
  if (!best || best.r.distanceM < 1) return null;
  return { distanceM: best.r.distanceM, dir: compassOf(bearingDeg(best.r.point, p)), fenceId: best.f.id };
}

/** The line is said only for a position that can be trusted: a collar reported inside its window. A quiet collar or a manual position says nothing. */
export const outsideReliable = (confidence: Confidence | undefined): boolean => confidence === 'fresh';

/** "420 м" / "1,3 км": below a kilometre to tens of metres (never "0 м"), from a kilometre one decimal with a comma */
export function distanceLabel(m: number, unitM: string, unitKm: string): string {
  if (!Number.isFinite(m) || m < 0) return '';
  if (m < 995) return `${Math.max(10, Math.round(m / 10) * 10)}\u00A0${unitM}`;
  return `${formatNumber(m / 1000, { minFrac: 1, maxFrac: 1 })}\u00A0${unitKm}`;
}

export interface OutsideAnimal { id: string; label: string; position: [number, number]; distanceM: number; dir: Compass }
/** every animal of status "danger" with a position, with its distance to the nearest pen; nearest first. Needs at least one pen (the distance is to it). */
export function outsideAnimals(animals: readonly { id: string; label: string; status: string; lat: number | null; lng: number | null }[], fences: readonly RingFence[]): OutsideAnimal[] {
  const out: OutsideAnimal[] = [];
  for (const a of animals) {
    if (a.status !== 'danger' || a.lat == null || a.lng == null) continue;
    const o = outsideFrom({ lat: a.lat, lng: a.lng }, fences);
    if (o) out.push({ id: a.id, label: a.label, position: [a.lng, a.lat], distanceM: o.distanceM, dir: o.dir });
  }
  return out.sort((x, y) => x.distanceM - y.distanceM);
}
