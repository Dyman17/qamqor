// Plain GeoJSON for the map layers, in [longitude, latitude] order. Pure: node --test runs it, no map module is imported.
// A record with a non-finite or out-of-range coordinate is SKIPPED and counted, never drawn at 0,0.
import type { MapAnimal, MapFence } from './types.ts';
import { statusShape } from '../services/statusShape.ts';

export type Position = [number, number];
export interface PointFeature {
  type: 'Feature';
  id: string;
  geometry: { type: 'Point'; coordinates: Position };
  properties: { id: string; label: string; status: string; icon: string; uncertain: number; out: number };
}
export interface PolygonFeature {
  type: 'Feature';
  id: string;
  geometry: { type: 'Polygon'; coordinates: Position[][] };
  properties: { id: string; label: string };
}
export interface FeatureCollection<F> {
  type: 'FeatureCollection';
  features: F[];
}

export const isLngLat = (lng: unknown, lat: unknown): boolean =>
  typeof lng === 'number' && typeof lat === 'number' && Number.isFinite(lng) && Number.isFinite(lat) && lng >= -180 && lng <= 180 && lat >= -90 && lat <= 90;

/** a coordinate the map may draw: in range AND not exactly 0,0 (a missing fix is often reported as 0,0: it would pull the whole view to the sea) */
export const isDrawable = (lng: unknown, lat: unknown): boolean => isLngLat(lng, lat) && !(lng === 0 && lat === 0);

/** the name of the icon image of a status (one image per shape, drawn by scripts/gen-map-icons.mjs) */
export const iconName = (status: string): string => `animal-${statusShape(status)}`;

export function animalsToGeoJSON(animals: readonly MapAnimal[]): { collection: FeatureCollection<PointFeature>; skipped: number; unlocated: number } {
  const features: PointFeature[] = [];
  let skipped = 0;
  let unlocated = 0;
  for (const a of animals) {
    if (a.lat == null || a.lng == null) {
      unlocated++; // not an error: the animal simply has no position yet
      continue;
    }
    if (!isDrawable(a.lng, a.lat)) {
      skipped++;
      continue;
    }
    features.push({
      type: 'Feature',
      id: a.id,
      geometry: { type: 'Point', coordinates: [a.lng, a.lat] },
      properties: { id: a.id, label: a.label, status: a.status, icon: iconName(a.status), uncertain: a.confidence === 'fresh' ? 0 : 1, out: a.status === 'danger' ? 1 : 0 },
    });
  }
  return { collection: { type: 'FeatureCollection', features }, skipped, unlocated };
}

export function fencesToGeoJSON(fences: readonly MapFence[]): { collection: FeatureCollection<PolygonFeature>; skipped: number } {
  const features: PolygonFeature[] = [];
  let skipped = 0;
  for (const f of fences) {
    const ring: Position[] = [];
    let bad = false;
    if (!Array.isArray(f.ring)) {
      skipped++;
      continue;
    }
    for (const p of f.ring) {
      if (!p || !isDrawable(p.lng, p.lat)) {
        bad = true;
        break;
      }
      ring.push([p.lng, p.lat]);
    }
    // a closing vertex equal to the first is dropped, then the ring is closed again: at least 3 distinct corners
    if (!bad && ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) ring.pop();
    const distinct = new Set(ring.map((p) => `${p[0]},${p[1]}`)).size;
    if (bad || distinct < 3) {
      skipped++;
      continue;
    }
    features.push({ type: 'Feature', id: f.id, geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]]] }, properties: { id: f.id, label: f.label } });
  }
  return { collection: { type: 'FeatureCollection', features }, skipped };
}

/** [west, south, east, north] of the drawable herd and fences, or null when there is nothing to fit */
export function herdBounds(animals: FeatureCollection<PointFeature>, fences: FeatureCollection<PolygonFeature>): [number, number, number, number] | null {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const add = (p: Position) => {
    w = Math.min(w, p[0]);
    e = Math.max(e, p[0]);
    s = Math.min(s, p[1]);
    n = Math.max(n, p[1]);
  };
  animals.features.forEach((f) => add(f.geometry.coordinates));
  fences.features.forEach((f) => f.geometry.coordinates[0].forEach(add));
  if (!Number.isFinite(w)) return null;
  // one animal (or all on one spot): a view about 400 m across, not an infinite zoom
  const MIN_SPAN = 0.004;
  if (e - w < MIN_SPAN) {
    const c = (e + w) / 2;
    w = c - MIN_SPAN / 2;
    e = c + MIN_SPAN / 2;
  }
  if (n - s < MIN_SPAN) {
    const c = (n + s) / 2;
    s = c - MIN_SPAN / 2;
    n = c + MIN_SPAN / 2;
  }
  return [Math.max(-180, w), Math.max(-90, s), Math.min(180, e), Math.min(90, n)];
}

/** clusters only when many animals are drawn: more than 30 */
export const CLUSTER_ABOVE = 30;
export const shouldCluster = (drawn: number): boolean => drawn > CLUSTER_ABOVE;

/** a tap picks the feature NEAREST to the finger, not the first one the engine listed (animals standing close together) */
export function nearestFeature<F extends { geometry?: { type?: string; coordinates?: unknown } | null }>(tap: readonly [number, number] | null | undefined, features: readonly F[]): F | null {
  if (!tap || !isLngLat(tap[0], tap[1])) return features[0] ?? null;
  const k = Math.cos((tap[1] * Math.PI) / 180);
  let best: F | null = null;
  let bestD = Infinity;
  for (const f of features) {
    const c = f.geometry?.type === 'Point' && Array.isArray(f.geometry.coordinates) ? (f.geometry.coordinates as unknown[]) : null;
    if (!c || !isLngLat(c[0], c[1])) continue;
    const dx = ((c[0] as number) - tap[0]) * k;
    const dy = (c[1] as number) - tap[1];
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = f;
    }
  }
  return best ?? features[0] ?? null;
}
