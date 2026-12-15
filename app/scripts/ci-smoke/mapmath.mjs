// Where an animal is on the screen right after the first fit (MapLibre fitBounds: web mercator, 512 px tiles, centre of the padded box).
// An estimate to aim a tap at; the scenario verifies the result and says "not run" when it cannot be reliable.
const rad = Math.PI / 180;
export const mercX = (lng) => (lng + 180) / 360;
export const mercY = (lat) => 0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * rad) / 2)) / (2 * Math.PI);

/** same as herdBounds in src/map/geojson.ts: animals and fence rings, a minimum span of 0.004 degrees */
export function boundsOf(points) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const [lng, lat] of points) { w = Math.min(w, lng); e = Math.max(e, lng); s = Math.min(s, lat); n = Math.max(n, lat); }
  const MIN = 0.004;
  if (e - w < MIN) { const c = (e + w) / 2; w = c - MIN / 2; e = c + MIN / 2; }
  if (n - s < MIN) { const c = (n + s) / 2; s = c - MIN / 2; n = c + MIN / 2; }
  return [w, s, e, n];
}

/** box: {w,h} in dp; pad: {top,right,bottom,left} in dp. Returns project(lng, lat) -> {x,y} in dp inside the box, and the zoom. */
export function fitProjection(bounds, box, pad) {
  const [w, s, e, n] = bounds;
  const dx = mercX(e) - mercX(w), dy = mercY(s) - mercY(n);
  const aw = box.w - pad.left - pad.right, ah = box.h - pad.top - pad.bottom;
  const zoom = Math.min(18, Math.max(3, Math.min(Math.log2(aw / (dx * 512)), Math.log2(ah / (dy * 512)))));
  const scale = 512 * 2 ** zoom;
  const cx = (mercX(w) + mercX(e)) / 2, cy = (mercY(s) + mercY(n)) / 2;
  const ox = pad.left + aw / 2, oy = pad.top + ah / 2;
  return { zoom, project: (lng, lat) => ({ x: ox + (mercX(lng) - cx) * scale, y: oy + (mercY(lat) - cy) * scale }) };
}

/** the points the app's first fit shows (src/map/geojson.ts fitPoints): the pen, and the animals within one pen-box size of it (at least 0.003 deg); an outlier is left out */
export function fitPointsOf(animals, ring) {
  const all = animals.filter((a) => a.lat != null && a.lng != null).map((a) => [a.lng, a.lat]);
  if (!ring?.length) return all;
  const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
  const w = Math.min(...xs), e = Math.max(...xs), s = Math.min(...ys), n = Math.max(...ys);
  const reach = Math.max(0.003, e - w, n - s);
  return [...ring, ...all.filter((p) => p[0] >= w - reach && p[0] <= e + reach && p[1] >= s - reach && p[1] <= n + reach)];
}
