// A rough estimate of what an animal is doing, from the LAST TWO points of its track (design v5 next.md, plan row 8г). Pure.
// The server gives points, not movement: this is an ESTIMATE and the screens say so. It exists only for a reliable pair; otherwise 'unknown'
// (never a guess). Reliable = both points GPS (not MANUAL/DEMO, not an older server without the origin field), both with a reliable time,
// the same segment, distinct times, the newest point not stale, and the two points at most 10 minutes apart.
import type { TrackPoint } from '../types';

/** the newest point must be at most this old (the same 10 minutes as the freshness window of a position) */
export const NEWEST_MAX_AGE_MS = 10 * 60_000;
/** the two points may be at most this far apart in time */
export const PAIR_MAX_GAP_MS = 10 * 60_000;
/** accuracy used for a point that has none (null, 0 or negative: a collar's 0 means "unknown", not "perfect"): conservative */
export const DEFAULT_ACCURACY_M = 25;
/** the smallest jitter floor, even for two very accurate points */
export const MIN_FLOOR_M = 10;
/** faster than this is a GPS glitch for cattle and sheep, not movement */
export const MAX_PLAUSIBLE_KMH = 60;

export type Compass = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW';
export type UnknownReason = 'few' | 'source' | 'time' | 'segment' | 'order' | 'old' | 'gap' | 'implausible';

export type Motion =
  | { kind: 'still' }
  | { kind: 'moving'; speedKmh: number; heading: Compass; headingDeg: number }
  | { kind: 'unknown'; reason: UnknownReason };

const COMPASS: Compass[] = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const R = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;

/** metres between two points (haversine) */
export function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** the initial bearing from a to b, 0 (north) .. <360, clockwise */
export function bearingDeg(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const dLng = rad(b.lng - a.lng);
  const y = Math.sin(dLng) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(dLng);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** 8 sectors of 45 degrees, north is -22.5 .. +22.5 (so 359 and 1 are both north) */
export function compassOf(deg: number): Compass {
  const d = ((deg % 360) + 360) % 360;
  return COMPASS[Math.floor((d + 22.5) / 45) % 8];
}

const accOf = (p: TrackPoint) => (typeof p.accuracyM === 'number' && Number.isFinite(p.accuracyM) && p.accuracyM > 0 ? p.accuracyM : DEFAULT_ACCURACY_M);

/** `points` in any order; only the two newest by time count. `now` is the clock of the device. */
export function estimateMotion(points: readonly TrackPoint[], now: number): Motion {
  const ok = points.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng) && Number.isFinite(Date.parse(p.at)));
  if (ok.length < 2) return { kind: 'unknown', reason: 'few' };
  const sorted = [...ok].sort((x, y) => Date.parse(x.at) - Date.parse(y.at));
  const a = sorted[sorted.length - 2];
  const b = sorted[sorted.length - 1];
  if (a.source !== 'GPS' || b.source !== 'GPS') return { kind: 'unknown', reason: 'source' };
  if (a.timeReliable !== true || b.timeReliable !== true) return { kind: 'unknown', reason: 'time' };
  if (a.segmentId == null || b.segmentId == null || a.segmentId !== b.segmentId) return { kind: 'unknown', reason: 'segment' };
  const ta = Date.parse(a.at);
  const tb = Date.parse(b.at);
  if (tb <= ta) return { kind: 'unknown', reason: 'order' };
  if (now - tb > NEWEST_MAX_AGE_MS) return { kind: 'unknown', reason: 'old' };
  if (tb - ta > PAIR_MAX_GAP_MS) return { kind: 'unknown', reason: 'gap' };
  const dist = distanceM(a, b);
  const floor = Math.max(MIN_FLOOR_M, accOf(a) + accOf(b));
  if (dist <= floor) return { kind: 'still' };
  const speedKmh = dist / 1000 / ((tb - ta) / 3_600_000);
  if (speedKmh > MAX_PLAUSIBLE_KMH) return { kind: 'unknown', reason: 'implausible' };
  const headingDeg = bearingDeg(a, b);
  return { kind: 'moving', speedKmh, heading: compassOf(headingDeg), headingDeg };
}
