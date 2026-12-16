// The terms of the map provider (OpenFreeMap, https://openfreemap.org/tos/ read 2026-11-24): an app may let the user download an area for offline use
// only if EACH download is at most 3,000 tiles, at most 50 MB, made with at most 4 parallel requests and sent with its own User-Agent.
// Here: the tile count and the size (the two a script can check before and during a download). The 4 requests and the User-Agent are native:
// plugins/withOfflineHttpPolicy.js. Pure: node --test runs this code.
export const MAX_TILES = 3000;
export const MAX_BYTES = 50_000_000; // decimal MB: the stricter reading of "50 MB"
export const MAX_PARALLEL_REQUESTS = 4;
/** the vector source of the style has no tiles above this zoom (the map overzooms them) */
export const SOURCE_MAX_ZOOM = 14;
export const MIN_ZOOM_FLOOR = 6;

export type Bounds = [west: number, south: number, east: number, north: number];

const clampLat = (lat: number) => Math.max(-85.0511, Math.min(85.0511, lat));

/** web-mercator tile column / row of a point at zoom z */
function tileX(lng: number, z: number): number {
  const n = 2 ** z;
  return Math.min(n - 1, Math.max(0, Math.floor(((lng + 180) / 360) * n)));
}
function tileY(lat: number, z: number): number {
  const n = 2 ** z;
  const r = (clampLat(lat) * Math.PI) / 180;
  return Math.min(n - 1, Math.max(0, Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)));
}

/** The number of tiles that cover `bounds` for zooms minZoom..maxZoom (whole numbers, both ends included). The corners may come in any order.
 *  It counts every zoom of the range as if it had tiles of its own, so it never UNDER-counts (the safe side of a limit). NaN or a bad range: Infinity. */
export function countTiles(bounds: Bounds, minZoom: number, maxZoom: number): number {
  const [a, b, c, d] = bounds;
  if (![a, b, c, d, minZoom, maxZoom].every(Number.isFinite) || !Number.isInteger(minZoom) || !Number.isInteger(maxZoom) || minZoom < 0 || maxZoom < minZoom || maxZoom > 22) return Infinity;
  const west = Math.min(a, c), east = Math.max(a, c), south = Math.min(b, d), north = Math.max(b, d);
  let total = 0;
  for (let z = minZoom; z <= maxZoom; z++) {
    const w = tileX(east, z) - tileX(west, z) + 1;
    const h = tileY(south, z) - tileY(north, z) + 1; // y grows to the south
    total += w * h;
  }
  return total;
}

export type Plan =
  | { ok: true; bounds: Bounds; minZoom: number; maxZoom: number; tiles: number }
  | { ok: false; reason: 'tooBig' | 'badBounds'; tilesAtSmallest: number };

/** Chooses the zooms for an area: the deepest maxZoom (at most SOURCE_MAX_ZOOM) whose count stays within MAX_TILES, from a fixed minZoom.
 *  An area that is too big even for the smallest detail is refused (several smaller downloads, each started by the user). */
export function planPack(bounds: Bounds, minZoom = 8): Plan {
  const smallest = countTiles(bounds, minZoom, minZoom + 2);
  if (!Number.isFinite(smallest)) return { ok: false, reason: 'badBounds', tilesAtSmallest: Infinity };
  for (let maxZoom = SOURCE_MAX_ZOOM; maxZoom >= minZoom + 2; maxZoom--) {
    const tiles = countTiles(bounds, minZoom, maxZoom);
    if (tiles <= MAX_TILES) return { ok: true, bounds, minZoom, maxZoom, tiles };
  }
  return { ok: false, reason: 'tooBig', tilesAtSmallest: smallest };
}

/** The box of some points (lng, lat) with a margin; a single point becomes a small box. null = no points. */
export function boundsOf(points: ReadonlyArray<readonly [number, number]>, margin = 0.2): Bounds | null {
  const ok = points.filter(([lng, lat]) => Number.isFinite(lng) && Number.isFinite(lat));
  if (!ok.length) return null;
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const [lng, lat] of ok) { w = Math.min(w, lng); e = Math.max(e, lng); s = Math.min(s, lat); n = Math.max(n, lat); }
  const dx = Math.max(e - w, 0.01) * margin, dy = Math.max(n - s, 0.01) * margin;
  return [w - dx, s - dy, e + dx, n + dy];
}

/** How far from a pen an animal still counts for the area to save (km): one garbage fix far away must not make the whole area too big. */
export const NEAR_PEN_KM = 3;

/** The points the saved area is built from: every pen vertex, plus the animals within NEAR_PEN_KM of a pen (the box of the pen grown by that distance).
 *  Without pens: all animals. Animals without a position are skipped. */
export function areaPoints(pens: ReadonlyArray<ReadonlyArray<readonly [number, number]>>, animals: ReadonlyArray<readonly [number, number]>, nearKm = NEAR_PEN_KM): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  const boxes: Array<{ w: number; s: number; e: number; n: number }> = [];
  for (const ring of pens) {
    const own = ring.filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
    if (!own.length) continue;
    for (const [x, y] of own) pts.push([x, y]);
    const lats = own.map((p) => p[1]);
    const dLat = nearKm / 111.32;
    const mid = (Math.min(...lats) + Math.max(...lats)) / 2;
    const dLng = nearKm / (111.32 * Math.max(0.05, Math.cos((mid * Math.PI) / 180)));
    boxes.push({ w: Math.min(...own.map((p) => p[0])) - dLng, e: Math.max(...own.map((p) => p[0])) + dLng, s: Math.min(...lats) - dLat, n: Math.max(...lats) + dLat });
  }
  for (const [x, y] of animals) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (!boxes.length || boxes.some((b) => x >= b.w && x <= b.e && y >= b.s && y <= b.n)) pts.push([x, y]);
  }
  return pts;
}

export type Overrun = 'tiles' | 'size' | null;
/** During a download: true as soon as the pack went past a limit. The pack is then stopped and deleted. */
export function overrun(status: { completedTileCount: number; completedResourceSize: number }): Overrun {
  if (status.completedTileCount > MAX_TILES) return 'tiles';
  if (status.completedResourceSize > MAX_BYTES) return 'size';
  return null;
}
