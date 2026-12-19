import type { AnimalDto, PenDto } from './api';
import { glyph, MARKER_SIZE } from './glyph';
import { cssVar, loadMapLibre, STYLE_URL } from './map-shared';
import { webgl2Available } from './webgl';

type Map = import('maplibre-gl').Map;
type Marker = import('maplibre-gl').Marker;

/**
 * The non-interactive map of the animal profile (system-site.md 3.6): the animal's marker and its pen outline on the same base style
 * as the map screen. Without tiles it falls back to the plain land colour, the marker stays.
 */
export function createMiniMap(host: HTMLElement, animal: AnimalDto, pen: PenDto | undefined, alive: () => boolean) {
  let map: Map | undefined;
  let marker: Marker | undefined;
  let ML: typeof import('maplibre-gl') | undefined;
  let fallback = false;
  const has = (a: AnimalDto): boolean => a.lat != null && a.lng != null;

  function drawMarker(a: AnimalDto): void {
    if (!map || !ML) return;
    if (!has(a)) { marker?.remove(); marker = undefined; return; }
    const size = MARKER_SIZE[a.status];
    const el = document.createElement('div');
    el.style.width = el.style.height = `${size}px`;
    el.innerHTML = glyph(a.status, size, true);
    marker?.remove();
    marker = new ML.Marker({ element: el }).setLngLat([a.lng!, a.lat!]).addTo(map);
  }
  function drawPen(): void {
    if (!map || !pen || map.getSource('pen')) return;
    map.addSource('pen', { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: pen.polygon } });
    map.addLayer({ id: 'pen-fill', source: 'pen', type: 'fill', paint: { 'fill-color': cssVar('--fence'), 'fill-opacity': 0.14 } });
    map.addLayer({ id: 'pen-line', source: 'pen', type: 'line', paint: { 'line-color': cssVar('--fence'), 'line-width': 3 } });
  }
  function frame(): void {
    if (!map || !ML) return;
    const pts: [number, number][] = pen ? (pen.polygon.coordinates[0] ?? []).map(([x, y]) => [x, y] as [number, number]) : [];
    if (has(animal)) pts.push([animal.lng!, animal.lat!]);
    if (pts.length < 2) return;
    const b = new ML.LngLatBounds(pts[0], pts[0]);
    for (const p of pts) b.extend(p);
    map.fitBounds(b, { padding: 40, maxZoom: 16, duration: 0 });
  }
  function settle(): void { drawPen(); drawMarker(animal); frame(); }

  if (!webgl2Available()) return { update(): void { /* text fallback is rendered by the view */ }, destroy(): void { /* nothing to free */ } };
  void loadMapLibre().then((mod) => {
    if (!alive()) return;
    ML = mod;
    map = new mod.Map({
      container: host, style: STYLE_URL, interactive: false, attributionControl: false,
      center: has(animal) ? [animal.lng!, animal.lat!] : [51.15, 43.65], zoom: has(animal) ? 15 : 8,
    });
    map.on('load', settle);
    map.on('error', () => {
      if (fallback || !map) return;
      fallback = true;
      map.once('styledata', settle);
      map.setStyle({ version: 8, sources: {}, layers: [{ id: 'land', type: 'background', paint: { 'background-color': cssVar('--map-land') } }] });
    });
  }).catch(() => undefined);

  return {
    update(a: AnimalDto): void {
      animal = a;
      if (!map || !ML) return;
      drawMarker(a);
      if (has(a)) map.easeTo({ center: [a.lng!, a.lat!], duration: 0 });
    },
    destroy(): void { marker?.remove(); map?.remove(); map = undefined; },
  };
}
