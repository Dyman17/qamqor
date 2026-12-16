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

const hav = (a, b) => { const r = (d) => d * Math.PI / 180; const h = Math.sin(r(b[1] - a[1]) / 2) ** 2 + Math.cos(r(a[1])) * Math.cos(r(b[1])) * Math.sin(r(b[0] - a[0]) / 2) ** 2; return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h))); };
/** the points the app's first fit shows (src/map/geojson.ts fitPoints): the pen; EVERY animal out of its zone (status 'danger') within 3 km of the pen box; the
 *  in-zone animals within one pen-box size of it (at least 0.003 deg). An in-zone wanderer and an out-of-zone animal beyond 3 km are left out. */
export function fitPointsOf(animals, ring) {
  const located = animals.filter((a) => a.lat != null && a.lng != null);
  if (!ring?.length) return located.map((a) => [a.lng, a.lat]);
  const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
  const w = Math.min(...xs), e = Math.max(...xs), s = Math.min(...ys), n = Math.max(...ys);
  const reach = Math.max(0.003, e - w, n - s);
  const mid = (n + s) / 2;
  const limit = Math.min(3000, 3 * Math.max(hav([w, mid], [e, mid]), hav([w, s], [w, n])));
  const keep = located.filter((a) => {
    const p = [a.lng, a.lat];
    if (a.status === 'danger') return hav(p, [Math.min(e, Math.max(w, p[0])), Math.min(n, Math.max(s, p[1]))]) <= limit;
    return p[0] >= w - reach && p[0] <= e + reach && p[1] >= s - reach && p[1] <= n + reach;
  });
  return [...ring, ...keep.map((a) => [a.lng, a.lat])];
}
