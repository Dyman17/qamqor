// Plain GeoJSON for the map layers, in [longitude, latitude] order. Pure: node --test runs it, no map module is imported.
// A record with a non-finite or out-of-range coordinate is SKIPPED and counted, never drawn at 0,0.
import type { MapAnimal, MapFence } from './types.ts';
import { statusShape } from '../services/statusShape.ts';

export type Position = [number, number];
export interface PointFeature {
  type: 'Feature';
  id: string;
  geometry: { type: 'Point'; coordinates: Position };
  properties: { id: string; label: string; status: string; icon: string; uncertain: number; out: number; dim: number };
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

/** An old position is told by a half-transparent marker ONLY for an animal in its zone (status ok). Attention, no connection and out of the zone are never faded: a quiet-looking
 *  alarm is the one thing the map must not do (the age of the signal is in the sheet instead). 1 = draw at half opacity. */
export const markerDim = (status: string, confidence: string): number => (status === 'ok' && confidence !== 'fresh' ? 1 : 0);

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
      properties: { id: a.id, label: a.label, status: a.status, icon: iconName(a.status), uncertain: a.confidence === 'fresh' ? 0 : 1, out: a.status === 'danger' ? 1 : 0, dim: markerDim(a.status, a.confidence) },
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

/** how far from the pens an in-zone animal may stand and still count for the first fit: the size of the pens' own box, at least this (degrees, about 330 m) */
export const OUTLIER_MIN_DEG = 0.003;
/** an animal that is OUT of its zone is always shown at the first fit (it is what the farmer must see), unless it is farther than this from the pens: then the
 *  pens keep the fit and the animal gets an edge indicator (EdgeChips) */
export const FAR_OUTSIDE_M = 3000;

const rad = (d: number) => (d * Math.PI) / 180;
/** metres between two points (haversine) */
export function metresBetween(a: Position, b: Position): number {
  const h = Math.sin(rad(b[1] - a[1]) / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(rad(b[0] - a[0]) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

interface Box { w: number; s: number; e: number; n: number }
function penBox(fences: FeatureCollection<PolygonFeature>): Box | null {
  const pen: Position[] = [];
  fences.features.forEach((f) => f.geometry.coordinates[0].forEach((p) => pen.push(p)));
  if (!pen.length) return null;
  const xs = pen.map((p) => p[0]), ys = pen.map((p) => p[1]);
  return { w: Math.min(...xs), e: Math.max(...xs), s: Math.min(...ys), n: Math.max(...ys) };
}
/** metres from a point to the pens' box (0 inside it) */
const distToBox = (p: Position, b: Box): number => metresBetween(p, [Math.min(b.e, Math.max(b.w, p[0])), Math.min(b.n, Math.max(b.s, p[1]))]);

/** how far an out-of-zone animal may stand from the pens and still be in the first fit: three pen sizes (the larger side of the pens' box), at most FAR_OUTSIDE_M */
export function strayLimitM(b: Box): number {
  const mid = (b.n + b.s) / 2;
  const side = Math.max(metresBetween([b.w, mid], [b.e, mid]), metresBetween([b.w, b.s], [b.w, b.n]));
  return Math.min(FAR_OUTSIDE_M, 3 * side);
}

/** the animals that are OUT of their zone and farther than strayLimitM from the pens: they are not in the fit, the screen points at them from the edge */
export function farOutsiders(animals: FeatureCollection<PointFeature>, fences: FeatureCollection<PolygonFeature>): Array<{ id: string; label: string; position: Position; distanceM: number }> {
  const box = penBox(fences);
  if (!box) return [];
  const limit = strayLimitM(box);
  return animals.features
    .filter((f) => f.properties.out === 1)
    .map((f) => ({ id: f.properties.id, label: f.properties.label, position: f.geometry.coordinates, distanceM: distToBox(f.geometry.coordinates, box) }))
    .filter((x) => x.distanceM > limit)
    .sort((a, b) => a.distanceM - b.distanceM);
}

/** The points the first fit has to show. With pens: the pens, EVERY out-of-zone animal (unless it is beyond FAR_OUTSIDE_M, see farOutsiders), and the in-zone
 *  animals that stand near the pens (within one pen-box size): a far-wandering in-zone animal must not shrink the pen into a corner. Without pens: every animal. */
export function fitPoints(animals: FeatureCollection<PointFeature>, fences: FeatureCollection<PolygonFeature>): Position[] {
  const box = penBox(fences);
  const all = animals.features;
  if (!box) return all.map((f) => f.geometry.coordinates);
  const pen: Position[] = [];
  fences.features.forEach((f) => f.geometry.coordinates[0].forEach((p) => pen.push(p)));
  const reach = Math.max(OUTLIER_MIN_DEG, box.e - box.w, box.n - box.s);
  const limit = strayLimitM(box);
  const keep = all.filter((f) => {
    const p = f.geometry.coordinates;
    if (f.properties.out === 1) return distToBox(p, box) <= limit;
    return p[0] >= box.w - reach && p[0] <= box.e + reach && p[1] >= box.s - reach && p[1] <= box.n + reach;
  });
  return [...pen, ...keep.map((f) => f.geometry.coordinates)];
}

/** [west, south, east, north] of the first fit (see fitPoints), or null when there is nothing to fit */
export function herdBounds(animals: FeatureCollection<PointFeature>, fences: FeatureCollection<PolygonFeature>): [number, number, number, number] | null {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const p of fitPoints(animals, fences)) {
    w = Math.min(w, p[0]);
    e = Math.max(e, p[0]);
    s = Math.min(s, p[1]);
    n = Math.max(n, p[1]);
  }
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

/**
 * Where a pen's name is anchored: on the TOP edge of the pen, in the middle of its width (the label hangs below this point, so it sits just
 * inside the edge). The middle of a pen is where animals stand; the edge is where they rarely are. The vertical line through the middle of the
 * bounding box is intersected with the ring and the highest crossing is taken, so a pen that is not a rectangle still gets a point ON its edge.
 */
export function topEdgePoint(ring: readonly Position[]): Position | null {
  if (ring.length < 3) return null;
  let w = Infinity, e = -Infinity, top = -Infinity, topAt: Position = ring[0];
  for (const p of ring) {
    w = Math.min(w, p[0]);
    e = Math.max(e, p[0]);
    if (p[1] > top) {
      top = p[1];
      topAt = p;
    }
  }
  const x = (w + e) / 2;
  let best = -Infinity;
  for (let i = 0; i + 1 < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[i + 1];
    if (x1 === x2) continue; // a vertical edge is met only at its ends, which the other edges give
    if ((x < Math.min(x1, x2)) || (x > Math.max(x1, x2))) continue;
    const y = y1 + ((y2 - y1) * (x - x1)) / (x2 - x1);
    if (y > best) best = y;
  }
  return Number.isFinite(best) ? [x, best] : topAt;
}

/** one point per pen, for its name (see topEdgePoint) */
export function fenceLabelPoints(fences: FeatureCollection<PolygonFeature>): FeatureCollection<{ type: 'Feature'; id: string; geometry: { type: 'Point'; coordinates: Position }; properties: { id: string; label: string } }> {
  const features = [];
  for (const f of fences.features) {
    const at = topEdgePoint(f.geometry.coordinates[0]);
    if (at) features.push({ type: 'Feature' as const, id: f.id, geometry: { type: 'Point' as const, coordinates: at }, properties: f.properties });
  }
  return { type: 'FeatureCollection', features };
}
