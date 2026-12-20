import { t } from '../i18n';
import type { PenDto } from './api';
import { toast } from './common';
import { cssVar, loadMapLibre, STYLE_URL } from './map-shared';
import { probeGpu, webgl2Available } from './webgl';
import { lsGet } from '../storage';
import { LICENSE_URL, readPrefs } from './map-mode';
import { createTerrain, session, type Terrain } from './map-terrain';

export type Vertex = [lng: number, lat: number];
type Marker = import('maplibre-gl').Marker;
type MapLibre = typeof import('maplibre-gl');

interface FenceMapOpts {
  select(id: string): void;
  change(points: Vertex[]): void;
  confirm(commit: boolean): void;
  state(state: 'loading' | 'ready' | 'error'): void;
  announce(message: string): void;
}

const ring = (zone: PenDto): Vertex[] => (zone.polygon.coordinates[0] ?? []).map(([lng, lat]) => [lng, lat]);
const mid = (a: Vertex, b: Vertex): Vertex => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const arrows: Record<string, Vertex> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
const bounded = ([lng, lat]: Vertex): Vertex => [Math.min(180, Math.max(-180, lng)), Math.min(90, Math.max(-90, lat))];

export function createFenceMap(host: HTMLElement, opts: FenceMapOpts) {
  let ML: MapLibre;
  let map: import('maplibre-gl').Map | undefined;
  let zones: PenDto[] = [];
  let selected: string | undefined;
  let draft: Vertex[] | null = null;
  let ready = false;
  let disposed = false;
  let enabled = true;
  let vertices: Marker[] = [];
  let edges: Marker[] = [];
  let labels: Marker[] = [];
  let locationMarker: Marker | undefined;
  let timer = 0;
  let terrain: Terrain | undefined;
  const gpu = probeGpu();
  /** The one attribution of this screen is its own line (`.fe-attr`); the terrain credit is added to it while the shading is on. */
  const attrEl = host.parentElement?.querySelector<HTMLElement>('.fe-attr') ?? null;
  const setAttr = (relief: boolean): void => {
    if (!attrEl) return;
    attrEl.textContent = t('a.map.attr');
    if (!relief) return;
    // the terrain credit and a real link to the licence text; the line wraps, the credit is never cut
    attrEl.append(` · ${t('a.map.attrDem')} · `);
    const a = document.createElement('a');
    a.href = LICENSE_URL; a.target = '_blank'; a.rel = 'noopener'; a.textContent = t('a.map.attrDemLic');
    attrEl.append(a);
  };

  function shapes(): void {
    if (!map || !ready) return;
    const data = {
      type: 'FeatureCollection' as const,
      features: zones.map((z) => ({
        type: 'Feature' as const,
        properties: { id: z.id, color: /^#[\da-f]{6}$/i.test(z.color) ? z.color : cssVar('--fence'), width: z.id === selected ? 4 : 3, edit: z.id === selected && draft ? 1 : 0 },
        geometry: z.id === selected && draft
          ? { type: 'Polygon' as const, coordinates: [[...draft, draft[0]]] }
          : z.polygon,
      })),
    };
    const source = map.getSource<import('maplibre-gl').GeoJSONSource>('fences');
    if (source) { source.setData(data); return; }
    map.addSource('fences', { type: 'geojson', data });
    map.addLayer({ id: 'fence-fill', source: 'fences', type: 'fill', paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.14 } });
    map.addLayer({ id: 'fence-casing', source: 'fences', type: 'line', layout: { 'line-join': 'round' }, paint: { 'line-color': cssVar('--surface'), 'line-width': ['+', ['get', 'width'], 2] } });
    map.addLayer({ id: 'fence-line', source: 'fences', type: 'line', layout: { 'line-join': 'round' }, filter: ['==', ['get', 'edit'], 0], paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'width'] } });
    map.addLayer({ id: 'fence-line-edit', source: 'fences', type: 'line', layout: { 'line-join': 'round' }, filter: ['==', ['get', 'edit'], 1], paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'width'], 'line-dasharray': [2, 1.5] } });
    map.on('click', 'fence-fill', (event) => {
      const id: unknown = event.features?.[0]?.properties.id;
      if (typeof id === 'string') opts.select(id);
    });
  }

  function drawLabels(): void {
    for (const m of labels) m.remove();
    labels = [];
    for (const z of zones) {
      const points = ring(z).slice(0, -1);
      if (!points.length || (z.id === selected && draft)) continue;
      const bounds = new ML.LngLatBounds();
      for (const p of points) bounds.extend(p);
      const label = document.createElement('span');
      label.className = 'ov-pen-chip fence-map-label';
      label.textContent = z.name;
      labels.push(new ML.Marker({ element: label }).setLngLat(bounds.getCenter()).addTo(map!));
    }
  }

  function fit(id?: string): void {
    if (!map || !ready) return;
    const bounds = new ML.LngLatBounds();
    for (const z of zones) {
      if (id && id !== z.id) continue;
      for (const p of ring(z)) bounds.extend(p);
    }
    if (!bounds.isEmpty()) map.fitBounds(bounds, { padding: { top: 48, right: 88, bottom: 48, left: 48 }, maxZoom: 17, duration: 0 });
  }

  function focusVertex(i: number): void {
    vertices[i]?.getElement().querySelector('button')?.focus({ preventScroll: true });
  }

  function updatePoints(points: Vertex[], focus?: number): void {
    draft = points;
    if (focus != null) { drawHandles(); focusVertex(focus); }
    else {
      vertices.forEach((m, i) => m.setLngLat(points[i]));
      edges.forEach((m, i) => m.setLngLat(mid(points[i], points[(i + 1) % points.length])));
    }
    shapes();
    opts.change(points);
  }

  function move(i: number, p: Vertex): void {
    if (!draft || !enabled) return;
    const points = [...draft];
    points[i] = bounded(p);
    updatePoints(points);
  }

  function enableHandles(canMove: boolean): void {
    enabled = canMove;
    for (const m of [...vertices, ...edges]) m.getElement().querySelector('button')!.disabled = !enabled;
  }

  function marker(point: Vertex, type: 'vertex' | 'edge', index: number): { marker: Marker; button: HTMLButtonElement } {
    const element = document.createElement('div');
    element.className = 'fence-handle';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `fence-${type}`;
    button.disabled = !enabled;
    button.setAttribute('aria-label', t(type === 'vertex' ? 'a.fence.vertex' : 'a.fence.edge', { n: index + 1 }));
    if (type === 'vertex') button.setAttribute('aria-describedby', 'fence-keys fence-minimum');
    element.append(button);
    return { marker: new ML.Marker({ element }).setLngLat(point).addTo(map!), button };
  }

  function bindVertex(button: HTMLButtonElement, i: number): void {
    let pointer: number | null = null;
    let origin: { x: number; y: number } | undefined;
    button.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary || e.button !== 0 || !draft || !enabled || !map) return;
      e.stopPropagation();
      button.focus({ preventScroll: true });
      button.setPointerCapture(e.pointerId);
      pointer = e.pointerId;
      const p = map.project(draft[i]);
      origin = { x: p.x - e.clientX, y: p.y - e.clientY };
    });
    button.addEventListener('pointermove', (e) => {
      if (e.pointerId !== pointer || !origin || !map) return;
      const p = map.unproject([e.clientX + origin.x, e.clientY + origin.y]);
      move(i, [p.lng, p.lat]);
    });
    button.addEventListener('lostpointercapture', () => { pointer = null; origin = undefined; });
    // MapLibre listens to compatibility mouse and touch events to start camera panning.
    for (const kind of ['mousedown', 'touchstart', 'click', 'dblclick']) button.addEventListener(kind, (e) => e.stopPropagation());

    button.addEventListener('keydown', (e) => {
      if (!draft || !enabled || e.altKey || e.ctrlKey || e.metaKey) return;
      const d = arrows[e.key];
      if (!d && !['Enter', 'Escape', 'Delete'].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      if (d) {
        const step = e.shiftKey ? 10 : 1;
        const [lng, lat] = draft[i];
        const lonMeters = 111320 * Math.max(0.00001, Math.cos(lat * Math.PI / 180));
        move(i, [lng + d[0] * step / lonMeters, lat + d[1] * step / 110540]);
        opts.announce(t('a.fence.vertexPosition', { n: i + 1, lng: draft[i][0].toFixed(6), lat: draft[i][1].toFixed(6) }));
      } else if (e.key === 'Delete') {
        if (draft.length === 3) opts.announce(t('a.fence.minimum'));
        else updatePoints(draft.filter((_, index) => index !== i), Math.min(i, draft.length - 2));
      } else opts.confirm(e.key === 'Enter');
    });
  }

  function drawHandles(): void {
    for (const m of [...vertices, ...edges]) m.remove();
    vertices = [];
    edges = [];
    if (!draft) return;
    const points = draft;
    points.forEach((point, i) => {
      const vertex = marker(point, 'vertex', i);
      bindVertex(vertex.button, i);
      vertices.push(vertex.marker);
    });
    points.forEach((point, i) => {
      const edge = marker(mid(point, points[(i + 1) % points.length]), 'edge', i);
      edge.button.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!draft || !enabled) return;
        if (draft.length === 500) { opts.announce(t('a.fence.maximum')); return; }
        const next = [...draft];
        next.splice(i + 1, 0, mid(draft[i], draft[(i + 1) % draft.length]));
        updatePoints(next, i + 1);
      });
      edges.push(edge.marker);
    });
  }

  const ro = new ResizeObserver(() => map?.resize());
  ro.observe(host);
  void (async () => {
    try {
      if (!webgl2Available()) { opts.state('error'); return; }
      ML = await loadMapLibre();
      if (disposed) return;
      map = new ML.Map({
        container: host, style: STYLE_URL, center: [51.15, 43.65], zoom: 8,
        dragRotate: false, pitchWithRotate: false, touchPitch: false, maxPitch: 0,
        renderWorldCopies: false, attributionControl: false,
      });
      map.touchZoomRotate.disableRotation();
      map.keyboard.disableRotation();
      map.getCanvas().setAttribute('aria-label', t('a.map.container'));
      // terrain shading only, in 2D, by the same rule as the herd map (3D is never offered while a zone is edited)
      terrain = createTerrain({
        map: () => map ?? null, ready: () => ready, cssVar, attribution: () => '', reduceMotion: () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
        ctx: () => ({ probe: gpu, wide: window.matchMedia('(min-width: 1024px)').matches, offline: false, editLock: true, prefs: { ...readPrefs(lsGet), view: '2d' }, session }),
        busy: () => true,
        onStep: (step) => setAttr(step !== 'flat'),
        onAuto: () => undefined,
        onDemFail: () => opts.announce(t('a.map3d.demFail')),
        onTiles: () => undefined,
      });
      const becomeReady = (): void => {
        if (disposed || ready) return;
        ready = true;
        window.clearTimeout(timer);
        shapes();
        drawLabels();
        fit(selected);
        drawHandles();
        opts.state('ready');
        void terrain?.reconcile('restore');
      };
      // no basemap (tiles blocked, offline farm): the zones are still drawn and editable over a plain land background
      let usedFallback = false;
      const useFallback = (): void => {
        if (usedFallback || ready || !map || disposed) return;
        usedFallback = true;
        const land = cssVar('--map-land');
        map.once('styledata', becomeReady);
        map.setStyle({ version: 8, sources: {}, layers: [{ id: 'land', type: 'background', paint: { 'background-color': land } }] });
      };
      timer = window.setTimeout(() => { if (!ready) useFallback(); }, 10000);
      map.on('error', (e) => { if (terrain?.handleError(e, ready)) return; if (!ready && !disposed) useFallback(); });
      map.on('load', () => { if (!usedFallback) becomeReady(); });
    } catch {
      if (!disposed) opts.state('error');
    }
  })();

  return {
    update(nextZones: PenDto[], id: string | undefined, points: Vertex[] | null, refit = false): void {
      zones = nextZones;
      selected = id;
      draft = points;
      if (!ready) return;
      shapes();
      drawLabels();
      if (refit) fit(selected);
      drawHandles();
    },
    focusVertex,
    enableHandles,
    center(): Vertex | null { const c = map?.getCenter(); return c ? [c.lng, c.lat] : null; },
    tool(action: string): void {
      if (!map || !ready) return;
      if (action === 'fit') fit();
      else if (action === 'locate') {
        const fail = () => { if (!disposed) toast(t('a.map.locateFail')); };
        if (!navigator.geolocation) { fail(); return; }
        navigator.geolocation.getCurrentPosition(({ coords }) => {
          if (disposed || !map) return;
          const point: Vertex = [coords.longitude, coords.latitude];
          const dot = document.createElement('span');
          dot.className = 'me-dot';
          locationMarker?.remove();
          locationMarker = new ML.Marker({ element: dot }).setLngLat(point).addTo(map);
          map.jumpTo({ center: point, zoom: Math.max(map.getZoom(), 15) });
        }, fail, { enableHighAccuracy: true, timeout: 10000 });
      } else map.jumpTo({ zoom: map.getZoom() + (action === 'in' ? 1 : -1) });
    },
    destroy(): void {
      disposed = true;
      window.clearTimeout(timer);
      terrain?.dispose();
      ro.disconnect();
      for (const m of [...vertices, ...edges, ...labels]) m.remove();
      locationMarker?.remove();
      map?.remove();
    },
  };
}
