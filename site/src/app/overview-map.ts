import { t } from '../i18n';
import { icon } from '../ui/icons';
import type { AnimalDto, PenDto } from './api';
import { statusWord } from './common';
import { STYLE_URL, cssVar, loadMapLibre } from './map-shared';

/**
 * The Overview mini-map (brief 6.1, 6.4): zone polygons and one marker per animal. Read-only (no drawing, no demo panel).
 * MapLibre and its worker come from the same lazy chunk as /app/map. Markers are links to the animal profile,
 * the status is carried by colour + glyph + the accessible name.
 */
const CLUSTER_MIN = 30;
/** white outline under the zone line, in px of total width (line 3 px + 1 px each side); measured on real tiles in the P1b QA */
const LINE_W = 3;
const CASING_W = 5;
const GLYPH: Record<AnimalDto['status'], string> = { ok: 'check', warning: 'warning', danger: 'warning-circle', offline: 'wifi-slash' };
const KEY_OF: Record<AnimalDto['status'], string> = { ok: 'ok', warning: 'warn', danger: 'out', offline: 'off' };

type MLMap = import('maplibre-gl').Map;
type MLMarker = import('maplibre-gl').Marker;

export interface MiniMap { update(animals: AnimalDto[], pens: PenDto[]): void; destroy(): void }
export interface MiniMapOpts { onStart(): void; onFail(): void; onOk(): void; label: string }

const ring = (p: PenDto): [number, number][] => (p.polygon.coordinates[0] ?? []).map((c) => [c[0], c[1]] as [number, number]);
const centroid = (p: PenDto): [number, number] => {
  const pts = ring(p).slice(0, -1);
  const n = Math.max(1, pts.length);
  return [pts.reduce((s, c) => s + c[0], 0) / n, pts.reduce((s, c) => s + c[1], 0) / n];
};

export function createMiniMap(host: HTMLElement, o: MiniMapOpts): MiniMap {
  let destroyed = false;
  let map: MLMap | null = null;
  let ML: typeof import('maplibre-gl') | null = null;
  let loaded = false;
  let fitted = false;
  let animals: AnimalDto[] = [];
  let pens: PenDto[] = [];
  const markers = new Map<string, { m: MLMarker; el: HTMLAnchorElement; status: string; name: string }>();
  let clusterMarkers: MLMarker[] = [];
  let penMarkers: MLMarker[] = [];
  let errAt = -Infinity;
  let recoveryTimer = 0;
  let ro: ResizeObserver | null = null;

  const mk = (a: AnimalDto): HTMLAnchorElement => {
    const el = document.createElement('a');
    el.href = `/app/herd/${encodeURIComponent(a.id)}`;
    paint(el, a);
    return el;
  };
  function paint(el: HTMLAnchorElement, a: AnimalDto): void {
    el.className = `ov-mk ${KEY_OF[a.status]}${a.isDemo ? ' demo' : ''}`;
    const demo = a.isDemo ? ` (${t('a.demo.tag')})` : '';
    el.setAttribute('aria-label', `${a.name}${demo}, ${statusWord(a.status)}`);
    el.innerHTML = icon(GLYPH[a.status], 16);
  }

  function drawPenLayers(): void {
    if (!map) return;
    const ok = cssVar('--ok');
    const fc = { type: 'FeatureCollection' as const, features: pens.map((p) => ({ type: 'Feature' as const, properties: { id: p.id, color: p.color || ok }, geometry: p.polygon })) };
    const src = map.getSource('pens') as import('maplibre-gl').GeoJSONSource | undefined;
    if (src) src.setData(fc as never);
    else {
      map.addSource('pens', { type: 'geojson', data: fc as never });
      map.addLayer({ id: 'pens-fill', type: 'fill', source: 'pens', paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.14 } });
      map.addLayer({ id: 'pens-casing', type: 'line', source: 'pens', layout: { 'line-join': 'round' }, paint: { 'line-color': cssVar('--surface-2-white'), 'line-width': CASING_W } });
      map.addLayer({ id: 'pens-line', type: 'line', source: 'pens', layout: { 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': LINE_W } });
    }
  }

  function drawPenMarkers(): void {
    if (!map || !ML) return;
    penMarkers.forEach((m) => m.remove());
    penMarkers = pens.map((p) => {
      const n = document.createElement('span');
      n.className = 'ov-pen-chip';
      n.textContent = p.name;
      return new ML!.Marker({ element: n }).setLngLat(centroid(p)).addTo(map!);
    });
  }

  function clearClusters(): void { clusterMarkers.forEach((m) => m.remove()); clusterMarkers = []; }

  function drawMarkers(): void {
    if (!map || !ML) return;
    const pos = animals.filter((a) => a.lat != null && a.lng != null);
    const cluster = pos.length > CLUSTER_MIN;
    if (cluster) {
      markers.forEach((v) => v.m.remove());
      markers.clear();
      clearClusters();
      const cells = new Map<string, AnimalDto[]>();
      for (const a of pos) {
        const p = map.project([a.lng!, a.lat!]);
        const k = `${Math.floor(p.x / 56)}:${Math.floor(p.y / 56)}`;
        (cells.get(k) ?? cells.set(k, []).get(k)!).push(a);
      }
      cells.forEach((g) => {
        if (g.length === 1) {
          const a = g[0];
          clusterMarkers.push(new ML!.Marker({ element: mk(a) }).setLngLat([a.lng!, a.lat!]).addTo(map!));
          return;
        }
        const c = document.createElement('a');
        c.href = '/app/map';
        c.className = 'ov-cluster num';
        c.textContent = String(g.length);
        c.setAttribute('aria-label', t('a.ov.mapCluster', { n: g.length }));
        const lng = g.reduce((s, a) => s + a.lng!, 0) / g.length;
        const lat = g.reduce((s, a) => s + a.lat!, 0) / g.length;
        clusterMarkers.push(new ML!.Marker({ element: c }).setLngLat([lng, lat]).addTo(map!));
      });
      return;
    }
    clearClusters();
    const seen = new Set<string>();
    for (const a of pos) {
      seen.add(a.id);
      const cur = markers.get(a.id);
      if (cur) {
        cur.m.setLngLat([a.lng!, a.lat!]);
        if (cur.status !== a.status || cur.name !== a.name) { paint(cur.el, a); cur.status = a.status; cur.name = a.name; }
      } else {
        const el = mk(a);
        markers.set(a.id, { m: new ML.Marker({ element: el }).setLngLat([a.lng!, a.lat!]).addTo(map), el, status: a.status, name: a.name });
      }
    }
    markers.forEach((v, id) => { if (!seen.has(id)) { v.m.remove(); markers.delete(id); } });
  }

  function fit(): void {
    if (!map || !ML) return;
    const b = new ML.LngLatBounds();
    let n = 0;
    animals.forEach((a) => { if (a.lat != null && a.lng != null) { b.extend([a.lng, a.lat]); n++; } });
    pens.forEach((p) => ring(p).forEach((c) => { b.extend(c); n++; }));
    if (n) { map.fitBounds(b, { padding: 40, maxZoom: 16, duration: 0 }); fitted = true; }
  }

  const failTimer = window.setTimeout(o.onFail, 10000);
  const recover = () => {
    window.clearTimeout(failTimer);
    o.onOk();
  };

  void (async () => {
    try {
      const mod = await loadMapLibre();
      if (destroyed) return;
      ML = mod;
      const first = animals.find((a) => a.lat != null && a.lng != null);
      map = new mod.Map({
        container: host, style: STYLE_URL,
        center: first ? [first.lng!, first.lat!] : [51.15, 43.65], zoom: first ? 14 : 8,
        interactive: false, attributionControl: { compact: false }, fadeDuration: 0,
      });
      if (destroyed) { map.remove(); map = null; return; }
      map.getCanvas().setAttribute('aria-label', o.label);
      // The style can accept overlays before the basemap's sources finish loading.
      map.on('style.load', drawPenLayers);
      map.on('load', () => { loaded = true; });
      map.on('error', (e) => {
        console.warn('[site] mini-map error:', e?.error?.message ?? e);
        if (destroyed) return;
        errAt = performance.now();
        window.clearTimeout(recoveryTimer);
        o.onFail();
      });
      map.on('idle', () => {
        if (destroyed || !loaded) return;
        window.clearTimeout(recoveryTimer);
        const remaining = 1500 - (performance.now() - errAt);
        if (remaining > 0) recoveryTimer = window.setTimeout(recover, Math.ceil(remaining));
        else recover();
      });
      if (typeof ResizeObserver !== 'undefined') {
        ro = new ResizeObserver(() => { if (map) { map.resize(); drawMarkers(); } });
        ro.observe(host);
      }
      drawPenMarkers();
      fit();
      drawMarkers();
      o.onStart();
    } catch (e) {
      console.warn('[site] mini-map failed to start:', e);
      window.clearTimeout(failTimer);
      window.clearTimeout(recoveryTimer);
      if (!destroyed) o.onFail();
    }
  })();

  return {
    update(a, p) {
      const penSig = (x: PenDto[]) => x.map((q) => `${q.id}:${q.name}:${q.color}:${JSON.stringify(q.polygon.coordinates)}`).join('|');
      const penChanged = penSig(p) !== penSig(pens);
      animals = a; pens = p;
      if (!map) return;
      if (penChanged) {
        if (map.getSource('pens')) drawPenLayers();
        drawPenMarkers();
        fitted = false;
      }
      if (!fitted) fit();
      drawMarkers();
    },
    destroy() {
      destroyed = true;
      window.clearTimeout(failTimer);
      window.clearTimeout(recoveryTimer);
      ro?.disconnect();
      markers.forEach((v) => v.m.remove());
      markers.clear();
      clearClusters();
      penMarkers.forEach((m) => m.remove());
      map?.remove();
      map = null;
    },
  };
}
