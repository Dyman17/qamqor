// The native surface: MapLibre (@maplibre/maplibre-react-native 11.5.2). Read-only: no location, no offline packs, no editing.
// Animals and fences are local GeoJSON built by the pure converters; the tile provider receives only the style/tile/glyph requests.
import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Camera, GeoJSONSource, Images, Layer, Map } from '@maplibre/maplibre-react-native';
import type { CameraRef, GeoJSONSourceRef } from '@maplibre/maplibre-react-native';
import { AttributionChip } from './AttributionChip';
import { useTheme } from '../theme/scale';
import { animalsToGeoJSON, fenceLabelPoints, fencesToGeoJSON, herdBounds, isLngLat, nearestFeature, shouldCluster } from './geojson';
import { declutterTrack, fenceAt, metresPerDp, trackBounds, trackToGeoJSON } from './trackGeo';
import { BASE_TIMEOUT_MS, STYLE_URL, baseMapNext, fallbackStyle, type BaseEvent } from './baseMap';
import { boundsCamera, clampZoom, fitPadding, shouldFit } from './camera';
import { EdgeChips, type FarAnimal } from './EdgeChips';
import { outsideAnimals } from './outside';
import type { BaseMapState, MapSurfaceHandle, MapSurfaceProps } from './types';

// Aktau; shown only until the first data arrives
const DEFAULT_CENTER: [number, number] = [51.157, 43.65];
const DEFAULT_ZOOM = 13;
/** an animal icon is a 64 px image drawn at this scale */
/** cluster radius in dp from the map's size: at least 48, 9 % of the short side beyond that */
export const clusterRadiusDp = (w: number, h: number): number => Math.max(48, Math.round(0.09 * Math.min(w || 0, h || 0)));
/** the attribution chip: 8 dp from the sheet and up to two lines (38 dp; its text grows by 1.2 at most with the system font, so the box stays this size): the fit keeps the pen above it */
export const CHIP_RESERVE = 46;
/** the control column on the right: 56 dp and a 16 dp margin */
export const CONTROLS_RESERVE = 72;
const ZERO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };
/**
 * Clustering is ON again (more than 30 drawn animals, only while the provider's glyphs are available: the count is a text layer; see `textOk`).
 * Earlier it was off. A cluster is only useful with its number, and neither way of drawing the number was proven on a
 * device: map text needs the provider's glyphs (no text was drawn on the emulator at all), and a count drawn as a bundled image was not
 * drawn either (images are registered as placeholders and replaced after an async load; the symbols laid out meanwhile are not relaid,
 * not proven). Every animal is therefore drawn as its own icon (outside animals on top); the totals are in the sheet.
 */
const NATIVE_CLUSTERING = true;
/** a small herd: only markers whose centres are closer than about a marker (24 dp) merge */
const SMALL_CLUSTER_RADIUS = 24;
/** every marker image is a 128 px canvas = 48 dp (scripts/gen-map-icons.mjs), the shape centred in it; 0.41 instead of 0.375 so the in-zone circle (22 dp with its white outline in the asset) reads as 24 dp */
const ICON_SCALE = 0.41;
/** the finger target around a drawn animal (dp): 24 each side of the centre, a 48 dp target for the 24 dp marker */
const HITBOX = { top: 24, right: 24, bottom: 24, left: 24 };

// MapLibre RN turns EVERY array whose first element is a string into an expression (MLRNStyleValue.kt), so a plain
// ['Noto Sans Bold'] became the unknown operator "Noto Sans Bold", the property was dropped and the default font stack
// (which the provider does not have) produced no text at all. A font stack must be a literal.
const FONT_BOLD = ['literal', ['Noto Sans Bold']] as never;
const FONT_REGULAR = ['literal', ['Noto Sans Regular']] as never;

const ICONS = {
  'animal-circle': require('../../assets/map/animal-circle.png'),
  'animal-diamond': require('../../assets/map/animal-diamond.png'),
  'animal-triangle': require('../../assets/map/animal-triangle.png'),
  'animal-ring': require('../../assets/map/animal-ring.png'),
};

export const MapSurface = forwardRef<MapSurfaceHandle, MapSurfaceProps>(function MapSurface(props, ref) {
  const { animals, fences, selectedId, insets, scopeKey, placing, draggableIds, onSelectAnimal, onPlace, onBaseState, onCapabilities, onSkipped, onUsable, labels, track, onSelectFence } = props;
  const { colors } = useTheme();
  const cameraRef = useRef<CameraRef>(null);
  const animalsSrc = useRef<GeoJSONSourceRef>(null);

  const gj = useMemo(() => animalsToGeoJSON(animals), [animals]);
  const fj = useMemo(() => fencesToGeoJSON(fences), [fences]);
  const fl = useMemo(() => fenceLabelPoints(fj.collection), [fj.collection]);
  const drawn = gj.collection.features.length;
  const tgRaw = useMemo(() => (track ? trackToGeoJSON(track) : null), [track]);
  // every animal outside its zone, nearest to the pen first: EdgeChips shows a chip for each one that is not on the visible part of the map
  const far = useMemo<FarAnimal[]>(() => outsideAnimals(animals, fences).map((x) => ({ id: x.id, label: x.label, position: x.position, distanceM: x.distanceM })), [animals, fences]);
  const flyTo = (a: FarAnimal) => {
    fitState.current.userMoved = true; // the user's own choice: a later resize does not refit over it
    try { cameraRef.current?.easeTo({ center: a.position, zoom: 14, duration: 600 }); } catch { /* the camera is not ready: the tap does nothing */ }
  };
  const bounds = useMemo(() => {
    const b = herdBounds(gj.collection, fj.collection);
    const tb = track ? trackBounds(track) : null;
    if (!tb) return b;
    return b ? ([Math.min(b[0], tb[0]), Math.min(b[1], tb[1]), Math.max(b[2], tb[2]), Math.max(b[3], tb[3])] as [number, number, number, number]) : tb;
  }, [gj.collection, fj.collection, track]);

  // ---- what the screen is told -------------------------------------------------------------------------------
  useEffect(() => {
    onCapabilities({ zoom: true, tiles: true });
    onUsable(true);
  }, [onCapabilities, onUsable]);
  useEffect(() => {
    onSkipped({ animals: gj.skipped, fences: fj.skipped });
  }, [gj.skipped, fj.skipped, onSkipped]);

  // ---- the background: the real style, or a plain one with the data still drawn -----------------------------
  const [fallback, setFallback] = useState(false);
  // without the provider there are no glyphs: no text layer is mounted at all (the cluster count is an image, not text)
  // the animals that may merge into a numbered disc are the quiet ones; an animal OUT of its zone and the selected one are never merged: they are drawn
  // from their own unclustered source (a cluster source cannot exclude features)
  const split = useMemo(() => {
    const solo = (f: (typeof gj.collection.features)[number]) => f.properties.out === 1 || f.properties.id === selectedId;
    return {
      merge: { ...gj.collection, features: gj.collection.features.filter((f) => !solo(f)) },
      solo: { ...gj.collection, features: gj.collection.features.filter(solo) },
    };
  }, [gj.collection, selectedId]);
  // clustering is on for ANY herd size (the render needs the provider's glyphs for the numbers): with up to CLUSTER_ABOVE animals only dots that really overlap merge
  const cluster = NATIVE_CLUSTERING && !fallback && split.merge.features.length > 1;
  const textOk = !fallback;
  const [mapKey, setMapKey] = useState(0);
  const [mapReady, setMapReady] = useState(false);
  const baseRef = useRef<BaseMapState>('loading');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fallbackRef = useRef(false);
  fallbackRef.current = fallback;
  const baseEvent = useCallback(
    (e: BaseEvent) => {
      const next = baseMapNext(baseRef.current, e);
      if (next !== baseRef.current) {
        baseRef.current = next;
        onBaseState(next);
      }
    },
    [onBaseState],
  );
  const clearTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const armTimer = useCallback(() => {
    clearTimer();
    // a style that never answered: the screen is told, and the data is drawn on the plain background meanwhile.
    // The timer is cleared the moment the style loads, so it can never remove a map that works (slow tiles included).
    timer.current = setTimeout(() => {
      if (baseRef.current === 'ready') return;
      baseEvent('timeout');
      if (baseRef.current === 'unavailable' && !fallbackRef.current) {
        setMapReady(false);
        setFallback(true);
        setMapKey((k) => k + 1);
      }
    }, BASE_TIMEOUT_MS);
  }, [baseEvent]);
  useEffect(() => {
    baseRef.current = 'loading';
    onBaseState('loading');
    armTimer();
    return clearTimer;
  }, [armTimer, onBaseState]);

  // the camera the user (or the first fit) left, kept so a style switch does not throw the view away
  const lastCam = useRef<{ center: [number, number]; zoom: number } | null>(null);
  const [cam, setCam] = useState<{ center: [number, number]; zoom: number } | null>(null); // the same camera as a state: the edge chips follow it
  // the marks of the track that would pile up under the animal's own marker (dots, rings, start rings within 12 dp) are not drawn; the radius follows the zoom
  const here = useMemo<[number, number] | null>(() => { const a = track ? gj.collection.features[0] : null; return a ? [a.geometry.coordinates[0], a.geometry.coordinates[1]] : null; }, [track, gj.collection]);
  const zoomStep = Math.round((cam?.zoom ?? DEFAULT_ZOOM) * 2) / 2;
  const tg = useMemo(() => (tgRaw ? declutterTrack(tgRaw, here, here ? 12 * metresPerDp(zoomStep, here[1]) : 0) : null), [tgRaw, here, zoomStep]);
  const fitState = useRef<{ fittedScope: string | null; userMoved: boolean }>({ fittedScope: null, userMoved: false });
  const lastScope = useRef(scopeKey);
  if (lastScope.current !== scopeKey) {
    lastScope.current = scopeKey;
    fitState.current = { fittedScope: null, userMoved: false };
  }

  // the STYLE is the sign of readiness: from then on the layers can draw and the camera can move. A failure after that (one
  // tile, a glyph range) is ignored here: it never removes a working background.
  const onStyleLoaded = () => {
    setMapReady(true);
    if (!fallbackRef.current) {
      clearTimer();
      baseEvent('loaded');
    } else {
      settleFit();
    }
  };
  // Every time the map ENTERS the plain (no background) style it is a new native view on the camera we left: the herd is fitted there once, and again
  // a moment later (the camera of a view that has just loaded may not take the first move), unless the user has moved the map since entering.
  // Without this the banner says "shown" over an empty field until "Показать стадо" is pressed.
  const settleTimers = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  // the delayed fits must not run on a map that is gone
  useEffect(() => () => { settleTimers.current.forEach(clearTimeout); settleTimers.current = []; }, []);
  const settleFit = () => {
    settleTimers.current.forEach(clearTimeout);
    settleTimers.current = [];
    fitState.current.fittedScope = lastScope.current;
    const go = () => { if (!fitState.current.userMoved) fitRef.current(0); };
    go();
    settleTimers.current.push(setTimeout(go, 350), setTimeout(go, 1100));
  };
  const onFailed = () => {
    if (fallbackRef.current || baseRef.current === 'ready') return;
    clearTimer();
    baseEvent('failed');
    setMapReady(false);
    setFallback(true);
    setMapKey((k) => k + 1);
  };
  // the plain style has nothing to download: its fit does not wait for any load event
  useEffect(() => {
    if (!fallback) return;
    // the plain map is a NEW native view with the initial camera: the herd is fitted once on it, or the banner would say "shown" over an empty field
    fitState.current = { fittedScope: null, userMoved: false };
    setMapReady(true);
    settleFit();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fallback, mapKey]);

  // ---- the camera --------------------------------------------------------------------------------------------
  const fit = useCallback(
    (duration: number) => {
      if (!bounds) return;
      try {
        cameraRef.current?.fitBounds(bounds, { padding: fitPadding(ZERO_INSETS), duration });
      } catch {
        // the camera is not ready: the next change of the data or the insets tries again
      }
    },
    [bounds],
  );
  const fitRef = useRef(fit);
  fitRef.current = fit;
  const insetsRef = useRef(insets);
  insetsRef.current = insets;
  useEffect(() => {
    if (!mapReady) return;
    if (shouldFit(fitState.current, scopeKey, !!bounds)) {
      fitState.current.fittedScope = scopeKey;
      fit(0);
    }
  }, [mapReady, bounds, scopeKey, fit]);

  // a size change (rotation, split screen) or a change of what covers the map (the sheet) refits while the user has not moved the
  // camera since the last fit; once they have, the camera stays where it is
  const [box, setBox] = useState({ w: 0, h: 0 });
  const viewKey = `${Math.round(box.w)}x${Math.round(box.h)}|${Math.round(insets.top)},${Math.round(insets.right)},${Math.round(insets.bottom)},${Math.round(insets.left)}`;
  const lastView = useRef(viewKey);
  useEffect(() => {
    const changed = lastView.current !== viewKey;
    lastView.current = viewKey;
    if (!changed || !mapReady || box.w === 0) return;
    if (fitState.current.userMoved || fitState.current.fittedScope === null) return;
    const id = setTimeout(() => fit(250), 200); // after the new inset reached the native map
    return () => clearTimeout(id);
  }, [viewKey, box.w, mapReady, fit]);

  useImperativeHandle(
    ref,
    () => ({
      showHerd() {
        fitState.current.userMoved = false;
        fit(400);
      },
      zoomBy(delta: number) {
        const moved = fitState.current.userMoved;
        fitState.current.userMoved = true; // the buttons are the user's own move: a later resize does not refit
        // the zoom is the one we last heard of (or started at): asking the native map before it is ready can crash it
        const z = lastCam.current?.zoom ?? initialRef.current.zoom ?? DEFAULT_ZOOM;
        // zoom about the selected animal; with none, about the middle of the herd while the camera is still the fitted one (zooming about
        // the screen centre slid the herd out of view), and about where the user left the camera once they have moved it
        const sel = live.current.selectedId ? live.current.positions[live.current.selectedId] : undefined;
        const centre = sel ?? (!moved && live.current.herdCentre ? live.current.herdCentre : undefined);
        try {
          if (centre) cameraRef.current?.easeTo({ center: centre, zoom: clampZoom(z + delta), duration: 250 });
          else cameraRef.current?.zoomTo(clampZoom(z + delta), { duration: 250 });
        } catch {
          // a camera that is not ready yet ignores the tap
        }
      },
      retryBase() {
        clearTimer();
        baseEvent('retry');
        setFallback(false);
        setMapReady(false);
        setMapKey((k) => k + 1);
        armTimer();
      },
    }),
    [fit, baseEvent, armTimer],
  );
  const initialRef = useRef<{ zoom?: number }>({});

  // ---- taps --------------------------------------------------------------------------------------------------
  const positions = useMemo(() => Object.fromEntries(gj.collection.features.map((f) => [f.properties.id, [f.geometry.coordinates[0], f.geometry.coordinates[1]] as [number, number]])) as Record<string, [number, number]>, [gj.collection]);
  // the zoom buttons keep the HERD in view: the middle of the pens and the animals in their zone. The fitted bounds also hold an animal outside, up
  // to 3 km away; zooming about their middle pushed the pen out of the visible area (the zoom-in picture on the tablet showed one pen corner)
  const herdCentre = useMemo<[number, number] | null>(() => {
    const pts: [number, number][] = [];
    fj.collection.features.forEach((f) => f.geometry.coordinates[0].forEach((p) => pts.push([p[0], p[1]])));
    gj.collection.features.forEach((f) => { if (f.properties.out !== 1) pts.push([f.geometry.coordinates[0], f.geometry.coordinates[1]]); });
    if (pts.length === 0) return bounds ? [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2] : null;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
  }, [bounds, fj.collection, gj.collection]);
  const penRings = useMemo(() => fj.collection.features.map((f) => ({ id: f.properties.id, xy: f.geometry.coordinates[0].map(([x, y]) => ({ x, y })) })), [fj.collection]);
  const live = useRef({ placing, selectedId, draggableIds, onPlace, onSelectAnimal, positions, herdCentre, onSelectFence, penRings });
  live.current = { placing, selectedId, draggableIds, onPlace, onSelectAnimal, positions, herdCentre, onSelectFence, penRings };
  // placement only in the explicit "place here" mode: neither a long press nor a plain tap can place an animal by accident
  const placeTarget = () => live.current.placing;

  // a tap on an animal selects it; a tap on a cluster zooms into it (the press does not also reach the map).
  // Of several features under the finger the NEAREST to the tap is chosen.
  const onAnimalPress = (e: { stopPropagation?: () => void; nativeEvent: { features?: { properties?: Record<string, unknown> | null; geometry?: { type?: string; coordinates?: unknown } }[]; lngLat?: unknown } }) => {
    e.stopPropagation?.();
    const tap = Array.isArray(e.nativeEvent.lngLat) && isLngLat(e.nativeEvent.lngLat[0], e.nativeEvent.lngLat[1]) ? (e.nativeEvent.lngLat as [number, number]) : null;
    const f = nearestFeature(tap, e.nativeEvent.features ?? []);
    const p = f?.properties;
    if (!p) return;
    if (typeof p.cluster_id === 'number') {
      const c = f?.geometry?.type === 'Point' && Array.isArray(f.geometry.coordinates) ? f.geometry.coordinates : null;
      const lng = c?.[0];
      const lat = c?.[1];
      if (!isLngLat(lng, lat)) return;
      animalsSrc.current
        ?.getClusterExpansionZoom(p.cluster_id)
        .then((z) => {
          if (Number.isFinite(z)) cameraRef.current?.easeTo({ center: [lng as number, lat as number], zoom: clampZoom(z + 0.5), duration: 350 });
        })
        .catch(() => {
          // the cluster went away while the question was open: nothing to zoom into
        });
      return;
    }
    if (typeof p.id === 'string') live.current.onSelectAnimal(p.id);
  };
  // an explicit placement: a tap (or a long press) in "place here" mode; the coordinate is validated first
  const placeAt = (lngLat: unknown) => {
    const target = placeTarget();
    if (!target || !Array.isArray(lngLat)) return;
    const [lng, lat] = lngLat as [unknown, unknown];
    if (!isLngLat(lng, lat)) return;
    live.current.onPlace(target, lat as number, lng as number);
  };

  // a tap on empty ground: in "place here" mode a placement, otherwise the pen under the finger opens (an animal's own tap never gets here:
  // its press stops propagating). The pen is found by the tapped coordinate (a pen is small: lng/lat are planar enough).
  const onMapTap = (lngLat: unknown) => {
    if (placeTarget()) return placeAt(lngLat);
    const open = live.current.onSelectFence;
    if (!open || !Array.isArray(lngLat) || !isLngLat(lngLat[0], lngLat[1])) return;
    const id = fenceAt(live.current.penRings, lngLat[0] as number, lngLat[1] as number);
    if (id) open(id);
  };

  // ---- drawing -----------------------------------------------------------------------------------------------
  // SHAPES and TEXT are separate sources and layers: when the provider's glyphs cannot be loaded, only the names are lost. The icons,
  // the fence outlines and the cluster discs never wait for a font. With the plain fallback style no text layer is mounted at all.
  const fenceLayers = useMemo(
    () => (
      <GeoJSONSource id="fences" data={fj.collection as never}>
        <Layer id="fence-fill" type="fill" paint={{ 'fill-color': colors.fenceFill }} />
        {/* the line lies on a white underlay (5 over 2.5) so it reads on any ground */}
        <Layer id="fence-line-under" type="line" layout={{ 'line-join': 'round' }} paint={{ 'line-color': colors.surface0, 'line-width': 5 }} />
        <Layer id="fence-line" type="line" layout={{ 'line-join': 'round' }} paint={{ 'line-color': colors.mapLine, 'line-width': 2.5 }} />
      </GeoJSONSource>
    ),
    [fj.collection, colors.fenceFill, colors.surface0, colors.mapLine],
  );
  // the track (the track screen): a white underlay keeps every line readable on any ground; the part outside is the danger colour
  const trackLayers = useMemo(
    () =>
      tg ? (
        <>
          <GeoJSONSource id="track-lines" data={tg.lines as never}>
            <Layer id="track-under" type="line" layout={{ 'line-join': 'round', 'line-cap': 'round' }} paint={{ 'line-color': colors.surface0, 'line-width': ['case', ['==', ['get', 'kind'], 'out'], 7, 6] as never }} />
            <Layer id="track-in" type="line" filter={['==', ['get', 'kind'], 'in']} layout={{ 'line-join': 'round', 'line-cap': 'round' }} paint={{ 'line-color': colors.ink, 'line-width': 3 }} />
            <Layer id="track-out" type="line" filter={['==', ['get', 'kind'], 'out']} layout={{ 'line-join': 'round', 'line-cap': 'butt' }} paint={{ 'line-color': colors.danger, 'line-width': 4, 'line-dasharray': [2, 1.5] }} />
          </GeoJSONSource>
          <GeoJSONSource id="track-dots" data={tg.dots as never}>
            <Layer id="track-dot" type="circle" paint={{ 'circle-radius': 3.5, 'circle-color': colors.offline, 'circle-stroke-color': colors.surface0, 'circle-stroke-width': 1 }} />
          </GeoJSONSource>
          <GeoJSONSource id="track-starts" data={tg.starts as never}>
            <Layer id="track-start" type="circle" paint={{ 'circle-radius': 5, 'circle-color': colors.surface0, 'circle-stroke-color': colors.ink, 'circle-stroke-width': 3 }} />
          </GeoJSONSource>
          <GeoJSONSource id="track-rings" data={tg.rings as never}>
            <Layer id="track-ring" type="circle" paint={{ 'circle-radius': 5, 'circle-color': colors.surface0, 'circle-stroke-color': colors.offline, 'circle-stroke-width': 3 }} />
          </GeoJSONSource>
        </>
      ) : null,
    [tg, colors.surface0, colors.ink, colors.danger, colors.offline],
  );
  const fenceNames = useMemo(
    () =>
      textOk ? (
        <GeoJSONSource id="fence-labels" data={fl as never}>
          <Layer
            id="fence-name"
            type="symbol"
            // the pen name is ALWAYS drawn (no collision test): it stands 2 em (24 dp) ABOVE the pen's top edge (the point is on the edge, see topEdgePoint),
            // above the discs of clusters that stand on the edge (a disc reaches about 20 dp), so it never covers a number
            layout={{ 'text-field': ['get', 'label'], 'text-font': FONT_BOLD, 'text-size': 12, 'text-anchor': 'bottom', 'text-offset': [0, -2], 'text-allow-overlap': true, 'text-ignore-placement': true }}
            paint={{ 'text-color': colors.mapLine, 'text-halo-color': colors.surface0, 'text-halo-width': 1.5 }}
          />
        </GeoJSONSource>
      ) : null,
    [fl, textOk, colors.mapLine, colors.surface0],
  );

  // the radius is in dp and follows the size of the map, so the same herd clusters alike on a phone and a tablet (48 dp on a 393 dp wide phone, 72 at 800 dp)
  const clusterRadius = shouldCluster(drawn) ? clusterRadiusDp(box.w, box.h) : SMALL_CLUSTER_RADIUS;
  const clusterProps = { cluster, clusterRadius, clusterMaxZoom: 16, clusterProperties: { outside: ['max', ['get', 'out']] as ['max', ['get', string]] } };
  const animalLayers = useMemo(
    () => (
      <GeoJSONSource
        // the source is rebuilt only when clustering is switched on or off, never on a plain refresh
        key={cluster ? `animals-clustered-${clusterRadius}` : 'animals-plain'}
        ref={animalsSrc}
        id="animals"
        data={split.merge as never}
        {...clusterProps}
        hitbox={HITBOX}
        onPress={onAnimalPress as never}
      >
        <Layer
          id="cluster-ring"
          type="circle"
          filter={['all', ['has', 'point_count'], ['==', ['get', 'outside'], 1]]}
          paint={{ 'circle-radius': 25, 'circle-color': colors.danger, 'circle-stroke-color': colors.surface0, 'circle-stroke-width': 2 }}
        />
        <Layer
          id="cluster"
          type="circle"
          filter={['has', 'point_count']}
          paint={{ 'circle-radius': 20, 'circle-color': colors.ok, 'circle-stroke-color': colors.surface0, 'circle-stroke-width': 3 }}
        />
        <Layer
          id="animal-icon"
          type="symbol"
          filter={['!', ['has', 'point_count']]}
          layout={{
            'icon-image': ['get', 'icon'],
            // the selected animal is drawn at 32 dp instead of 24 (a white ring and a 2 dp outline under it): never confused with its neighbours
            'icon-size': ['case', ['==', ['get', 'id'], selectedId ?? ''], ICON_SCALE * (32 / 24), ICON_SCALE],
            'icon-allow-overlap': true,
            // the icons take part in the collision: the pen name (a layer below) is hidden where an icon would cover it
            'icon-ignore-placement': false,
            // with overlap allowed a HIGHER key is drawn on top: an animal outside its fence is never hidden under another
            'symbol-sort-key': ['case', ['==', ['get', 'out'], 1], 1, 0],
          }}
          paint={{ 'icon-opacity': ['case', ['==', ['get', 'dim'], 1], 0.5, 1] }}
        />
      </GeoJSONSource>
    ),
    // onAnimalPress reads everything through `live`, so it is deliberately not a dependency
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [split, cluster, clusterRadius, textOk, colors.danger, colors.ok, colors.okHalo, colors.surface0],
  );
  // the animals that never merge: outside their zone, and the selected one. Drawn above the clusters, each its own marker.
  const soloLayers = useMemo(
    () => (
      <GeoJSONSource id="animals-solo" data={split.solo as never} hitbox={HITBOX} onPress={onAnimalPress as never}>
        {/* the selected animal: a white ring with a 2 dp outline in the primary colour under the larger marker */}
        <Layer
          id="animal-selected"
          type="circle"
          filter={['==', ['get', 'id'], selectedId ?? '']}
          paint={{ 'circle-radius': 21, 'circle-color': colors.surface0, 'circle-stroke-color': colors.ok, 'circle-stroke-width': 2 }}
        />
        <Layer
          id="animal-icon-solo"
          type="symbol"
          layout={{
            'icon-image': ['get', 'icon'],
            'icon-size': ['case', ['==', ['get', 'id'], selectedId ?? ''], ICON_SCALE * (32 / 24), ICON_SCALE],
            'icon-allow-overlap': true,
            'icon-ignore-placement': false,
            'symbol-sort-key': ['case', ['==', ['get', 'out'], 1], 1, 0],
          }}
          paint={{ 'icon-opacity': ['case', ['==', ['get', 'dim'], 1], 0.5, 1] }}
        />
      </GeoJSONSource>
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [split, selectedId, colors.ok, colors.surface0],
  );
  // the cluster numbers sit in their own source over the pen name layer: the name is placed AFTER them and moves aside (variable anchor) instead of
  // lying over a number; the discs themselves are in 'animals' below. Same data and same cluster settings, so the clusters are the same.
  const clusterCounts = useMemo(
    () =>
      cluster && textOk ? (
        <GeoJSONSource key={`animals-counts-${clusterRadius}`} id="animals-counts" data={split.merge as never} {...clusterProps}>
          <Layer
            id="cluster-count"
            type="symbol"
            filter={['has', 'point_count']}
            layout={{ 'text-field': ['get', 'point_count_abbreviated'], 'text-font': FONT_REGULAR, 'text-size': 14, 'text-allow-overlap': true, 'text-ignore-placement': false, 'text-padding': 16 } as never}
            paint={{ 'text-color': colors.surface0 }}
          />
        </GeoJSONSource>
      ) : null,
    // clusterProps is a constant of the render
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [gj.collection, cluster, clusterRadius, textOk, colors.surface0],
  );
  // names only for an animal outside the pen (white text on a danger halo, the nearest a text layer comes to the plaque of the design) and for the
  // selected one (ink on white); never for the rest, so 50 animals are not 50 words. Without glyphs no text layer is mounted at all.
  const NAME_OFFSET = ['case', ['==', ['get', 'out'], 1], ['literal', [0, 1.9]], ['literal', [0, 1.9]]] as never;
  const nameLayout = {
    'text-field': ['get', 'label'],
    // upright always; an uncertain position is already told by the half-transparent icon (an italic name read as a rendering fault)
    'text-font': FONT_REGULAR,
    'text-size': 14,
    'text-anchor': 'top',
    'text-offset': NAME_OFFSET,
    'text-optional': true,
    'text-allow-overlap': true,
  } as never;
  // the selected animal's name stands ABOVE its marker (the other animals and the cluster discs of a herd lie below and beside it more often than above) with a wider white
  // halo, so the letters stay readable when they do cross a dark disc. It is the topmost text layer: it is placed first and never hidden by a cluster number, and the
  // numbers (allow-overlap) are never hidden by it.
  const selectedNameLayout = { ...(nameLayout as object), 'text-anchor': 'bottom', 'text-offset': [0, -2.1], 'symbol-sort-key': 0 } as never;
  const animalNames = useMemo(
    () =>
      textOk ? (
        <GeoJSONSource id="animal-labels" data={gj.collection as never}>
          <Layer
            id="animal-name-selected"
            type="symbol"
            filter={['all', ['==', ['get', 'id'], selectedId ?? ''], ['!=', ['get', 'out'], 1]]}
            layout={selectedNameLayout}
            paint={{ 'text-color': colors.ink, 'text-halo-color': colors.surface0, 'text-halo-width': 3.5 }}
          />
          <Layer
            id="animal-name-out"
            type="symbol"
            filter={['==', ['get', 'out'], 1]}
            layout={nameLayout}
            paint={{ 'text-color': colors.danger, 'text-halo-color': colors.surface0, 'text-halo-width': 2.5 }}
          />
        </GeoJSONSource>
      ) : null,
    // nameLayout is a constant of the render
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [gj.collection, cluster, textOk, selectedId, colors.ink, colors.surface0, colors.danger],
  );

  // what the fit and the camera keep clear of: the bars and the sheet (insets) plus the attribution chip above the sheet and the control column at the right
  // the chip is 8 dp above the sheet and as tall as its text (up to 46 dp in all at the normal font, taller at a large one): the fit keeps clear of its real height
  const [chipH, setChipH] = useState(0);
  const chipReserve = Math.max(CHIP_RESERVE, Math.ceil(chipH) + 8);
  const nativeInset = useMemo(
    () => ({ top: Math.round(insets.top), right: Math.round(insets.right + CONTROLS_RESERVE), bottom: Math.round(insets.bottom + chipReserve), left: Math.round(insets.left) }),
    [insets.top, insets.right, insets.bottom, insets.left, chipReserve],
  );
  const mapStyle = useMemo(() => (fallback ? fallbackStyle(colors.mapLand) : STYLE_URL), [fallback, colors.mapLand]);
  const initial = useMemo(
    () => {
      // a map that is REMOUNTED (the plain style after a failed load, or Retry) starts ON the herd when the user has not moved the camera (or is entering the plain
      // style, which discards that): there is then no first camera to override and no move to wait for. Otherwise the camera we left.
      const onHerd = (fallback || !fitState.current.userMoved) && mapKey > 0 ? boundsCamera(bounds, box, nativeInset) : null;
      if (onHerd) return onHerd;
      return lastCam.current ? { center: lastCam.current.center, zoom: lastCam.current.zoom } : { center: DEFAULT_CENTER, zoom: DEFAULT_ZOOM };
    },
    // a new key means a new native map: take the camera we left at that moment
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mapKey],
  );
  initialRef.current = initial;

  return (
    <View
      style={StyleSheet.absoluteFill}
      accessibilityLabel={labels.surface}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        setBox((b) => (Math.round(b.w) === Math.round(width) && Math.round(b.h) === Math.round(height) ? b : { w: width, h: height }));
      }}
    >
      <Map
        key={mapKey}
        style={StyleSheet.absoluteFill}
        mapStyle={mapStyle as never}
        // what the top bar, the rail and the sheet cover: kept by the native map, so zoom, fit and "show the herd" all work about the visible area
        contentInset={nativeInset}
        logo={false}
        compass={false}
        scaleBar={false}
        // the attribution button is the provider's required credit: kept above the sheet, never covered by it
        attribution={false}
        touchRotate={false}
        touchPitch={false}
        onDidFinishLoadingStyle={onStyleLoaded}
        onDidFinishLoadingMap={onStyleLoaded}
        onDidFailLoadingMap={onFailed}
        onRegionDidChange={(e) => {
          const v = e.nativeEvent;
          if (isLngLat(v.center?.[0], v.center?.[1]) && Number.isFinite(v.zoom)) { lastCam.current = { center: [v.center[0], v.center[1]], zoom: v.zoom }; setCam(lastCam.current); }
          // only the user's own gesture stops the automatic fit; a camera move made by the app does not
          if (v.userInteraction) fitState.current.userMoved = true;
        }}
        onPress={(e) => onMapTap((e.nativeEvent as { lngLat?: unknown }).lngLat)}
        onLongPress={(e) => placeAt((e.nativeEvent as { lngLat?: unknown }).lngLat)}
      >
        <Camera ref={cameraRef} initialViewState={initial} minZoom={3} maxZoom={18} />
        <Images images={ICONS} />
        {fenceLayers}
        {trackLayers}
        {animalLayers}
        {clusterCounts}
        {soloLayers}
        {/* the pen name: always drawn, above the pen's top edge, on top of everything */}
        {fenceNames}
        {animalNames}
      </Map>
      <AttributionChip onHeight={(h) => setChipH((p) => (Math.abs(p - h) > 0.5 ? h : p))} left={Math.round(insets.left + 8)} bottom={Math.round(insets.bottom + 8)} maxWidth={Math.max(120, box.w - insets.left - insets.right - 16 - 80)} />
      {track ? null : <EdgeChips items={far} cam={cam} box={box} insets={nativeInset} onFly={flyTo} />}
    </View>
  );
});

export default MapSurface;
