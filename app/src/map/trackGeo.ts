// The track as plain GeoJSON for the map layers, [longitude, latitude] order. Pure: node --test runs it, no map module is imported.
import type { TrackModel, TrackPt } from '../track/segments.ts';
import { metresBetween } from './geojson.ts';

type Pos = [number, number];
type Position = Pos;
export interface LineF { type: 'Feature'; geometry: { type: 'LineString'; coordinates: Pos[] }; properties: { kind: 'in' | 'out' } }
export interface PointF { type: 'Feature'; geometry: { type: 'Point'; coordinates: Pos }; properties: { kind: string } }
export interface FC<F> { type: 'FeatureCollection'; features: F[] }

const pos = (p: TrackPt): Pos => [p.lng, p.lat];
const point = (p: TrackPt, kind: string): PointF => ({ type: 'Feature', geometry: { type: 'Point', coordinates: pos(p) }, properties: { kind } });

export interface TrackGeo {
  /** solid lines: inside (ink) and outside (danger) */
  lines: FC<LineF>;
  /** grey dots: operator-set positions and rows whose continuity is unknown */
  dots: FC<PointF>;
  /** the ring at the start of a line / of a single point */
  starts: FC<PointF>;
  /** grey rings: points whose time the collar did not know */
  rings: FC<PointF>;
}

export function trackToGeoJSON(m: TrackModel): TrackGeo {
  const out: TrackGeo = {
    lines: { type: 'FeatureCollection', features: [] },
    dots: { type: 'FeatureCollection', features: [] },
    starts: { type: 'FeatureCollection', features: [] },
    rings: { type: 'FeatureCollection', features: [] },
  };
  for (const part of m.parts) {
    if (part.kind === 'line') {
      for (const d of part.drawn) out.lines.features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: d.points.map(pos) }, properties: { kind: d.kind } });
      out.starts.features.push(point(part.points[0], 'start'));
    } else if (part.kind === 'single') out.starts.features.push(point(part.points[0], 'start'));
    else if (part.kind === 'unreliable') out.rings.features.push(point(part.points[0], 'unreliable'));
    else for (const p of part.points) out.dots.features.push(point(p, part.kind));
  }
  return out;
}

/** [west, south, east, north] of every point of the track; null when there is none */
export function trackBounds(m: TrackModel): [number, number, number, number] | null {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const part of m.parts) {
    for (const p of part.points) {
      w = Math.min(w, p.lng); e = Math.max(e, p.lng); s = Math.min(s, p.lat); n = Math.max(n, p.lat);
    }
  }
  return Number.isFinite(w) ? [w, s, e, n] : null;
}

/** is the screen point inside the ring (even-odd); a ring of fewer than 3 vertices contains nothing. Used to tell which pen a tap on the scheme hit. */
export function ringContains(ring: readonly { x: number; y: number }[], x: number, y: number): boolean {
  if (ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** The pen a tap landed in: of several nested pens the smallest. `ring` points are in any planar space (screen px on the scheme, lng/lat on a map: a pen is small enough). null = no pen there. */
export function fenceAt<T extends { id: string }>(fences: readonly (T & { xy: readonly { x: number; y: number }[] })[], x: number, y: number): string | null {
  let best: { id: string; area: number } | null = null;
  for (const f of fences) {
    if (!ringContains(f.xy, x, y)) continue;
    const xs = f.xy.map((p) => p.x), ys = f.xy.map((p) => p.y);
    const area = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
    if (!best || area < best.area) best = { id: f.id, area };
  }
  return best ? best.id : null;
}

/** metres in one dp at this zoom and latitude (512 px tiles, as MapLibre) */
export const metresPerDp = (zoom: number, lat: number): number => (40_075_016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);

/**
 * The marks of the track that would pile up under the animal's own marker are not drawn: dots, rings and start rings within `radiusM` of its current position
 * (the audit: a green dot, two empty rings and a black stroke in one spot cannot be read). The lines stay whole and the list under the map still has every point.
 */
export function declutterTrack(g: TrackGeo, at: Position | null, radiusM: number): TrackGeo {
  if (!at || !(radiusM > 0)) return g;
  const far = (f: PointF) => metresBetween(f.geometry.coordinates, at) > radiusM;
  return { ...g, dots: { ...g.dots, features: g.dots.features.filter(far) }, starts: { ...g.starts, features: g.starts.features.filter(far) }, rings: { ...g.rings, features: g.rings.features.filter(far) } };
}
