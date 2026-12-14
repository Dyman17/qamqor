// The native surface: MapLibre (@maplibre/maplibre-react-native 11.5.2). Read-only: no location, no offline packs, no editing.
// Animals and fences are local GeoJSON built by the pure converters; the tile provider receives only the style/tile/glyph requests.
import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Camera, GeoJSONSource, Images, Layer, Map } from '@maplibre/maplibre-react-native';
import type { CameraRef, GeoJSONSourceRef } from '@maplibre/maplibre-react-native';
import { useTheme } from '../theme/scale';
import { animalsToGeoJSON, fencesToGeoJSON, herdBounds, isLngLat, nearestFeature, shouldCluster } from './geojson';
import { BASE_TIMEOUT_MS, STYLE_URL, baseMapNext, fallbackStyle, type BaseEvent } from './baseMap';
import { COUNT_ICONS } from './countIcons';
import { clampZoom, fitPadding, shouldFit } from './camera';
import type { BaseMapState, MapSurfaceHandle, MapSurfaceProps } from './types';

// Aktau; shown only until the first data arrives
const DEFAULT_CENTER: [number, number] = [51.157, 43.65];
const DEFAULT_ZOOM = 13;
/** an animal icon is a 64 px image drawn at this scale */
const ZERO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };
/** a 64x32 px count image drawn at this scale (inside a 40 dp disc) */
const COUNT_ICON_SCALE = 0.6;
const ICON_SCALE = 0.42;
/** the finger target around a drawn animal (dp): 24 each side of the centre, so a 27 dp icon is still a 48 dp target */
const HITBOX = { top: 24, right: 24, bottom: 24, left: 24 };

// MapLibre RN turns EVERY array whose first element is a string into an expression (MLRNStyleValue.kt), so a plain
// ['Noto Sans Bold'] became the unknown operator "Noto Sans Bold", the property was dropped and the default font stack
// (which the provider does not have) produced no text at all. A font stack must be a literal.
const FONT_BOLD = ['literal', ['Noto Sans Bold']] as never;
const FONT_REGULAR = ['literal', ['Noto Sans Regular']] as never;
const FONT_ITALIC = ['literal', ['Noto Sans Italic']] as never;

const ICONS = {
  ...COUNT_ICONS,
  'animal-circle': require('../../assets/map/animal-circle.png'),
  'animal-diamond': require('../../assets/map/animal-diamond.png'),
  'animal-triangle': require('../../assets/map/animal-triangle.png'),
  'animal-square': require('../../assets/map/animal-square.png'),
};

export const MapSurface = forwardRef<MapSurfaceHandle, MapSurfaceProps>(function MapSurface(props, ref) {
  const { animals, fences, selectedId, insets, scopeKey, placing, draggableIds, onSelectAnimal, onPlace, onBaseState, onCapabilities, onSkipped, onUsable, labels } = props;
  const { colors } = useTheme();
  const cameraRef = useRef<CameraRef>(null);
  const animalsSrc = useRef<GeoJSONSourceRef>(null);

  const gj = useMemo(() => animalsToGeoJSON(animals), [animals]);
  const fj = useMemo(() => fencesToGeoJSON(fences), [fences]);
  const drawn = gj.collection.features.length;
  const bounds = useMemo(() => herdBounds(gj.collection, fj.collection), [gj.collection, fj.collection]);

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
  const cluster = shouldCluster(drawn); // the count is an image, so clustering works without the provider too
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
    }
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
    if (fallback) setMapReady(true);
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
        fitState.current.userMoved = true; // the buttons are the user's own move: a later resize does not refit
        // the zoom is the one we last heard of (or started at): asking the native map before it is ready can crash it
        const z = lastCam.current?.zoom ?? initialRef.current.zoom ?? DEFAULT_ZOOM;
        try {
          cameraRef.current?.zoomTo(clampZoom(z + delta), { duration: 250 });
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
  const live = useRef({ placing, selectedId, draggableIds, onPlace, onSelectAnimal });
  live.current = { placing, selectedId, draggableIds, onPlace, onSelectAnimal };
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

  // ---- drawing -----------------------------------------------------------------------------------------------
  // SHAPES and TEXT are separate sources and layers: when the provider's glyphs cannot be loaded, only the names are lost. The icons,
  // the fence outlines and the cluster discs never wait for a font. With the plain fallback style no text layer is mounted at all.
  const fenceLayers = useMemo(
    () => (
      <GeoJSONSource id="fences" data={fj.collection as never}>
        <Layer id="fence-fill" type="fill" paint={{ 'fill-color': colors.primary, 'fill-opacity': 0.14 }} />
        <Layer id="fence-line" type="line" paint={{ 'line-color': colors.ink, 'line-width': 2.5 }} />
      </GeoJSONSource>
    ),
    [fj.collection, colors.primary, colors.ink],
  );
  const fenceNames = useMemo(
    () =>
      textOk ? (
        <GeoJSONSource id="fence-labels" data={fj.collection as never}>
          <Layer
            id="fence-name"
            type="symbol"
            layout={{ 'text-field': ['get', 'label'], 'text-font': FONT_BOLD, 'text-size': 12, 'symbol-placement': 'point', 'text-optional': true }}
            paint={{ 'text-color': colors.ink, 'text-halo-color': colors.surface2White, 'text-halo-width': 1.5 }}
          />
        </GeoJSONSource>
      ) : null,
    [fj.collection, textOk, colors.ink, colors.surface2White],
  );

  const clusterProps = { cluster, clusterRadius: 48, clusterMaxZoom: 16, clusterProperties: { outside: ['max', ['get', 'out']] as ['max', ['get', string]] } };
  const animalLayers = useMemo(
    () => (
      <GeoJSONSource
        // the source is rebuilt only when clustering is switched on or off, never on a plain refresh
        key={cluster ? 'animals-clustered' : 'animals-plain'}
        ref={animalsSrc}
        id="animals"
        data={gj.collection as never}
        {...clusterProps}
        hitbox={HITBOX}
        onPress={onAnimalPress as never}
      >
        <Layer
          id="cluster-ring"
          type="circle"
          filter={['all', ['has', 'point_count'], ['==', ['get', 'outside'], 1]]}
          paint={{ 'circle-radius': 25, 'circle-color': colors.signalMap, 'circle-stroke-color': colors.ink, 'circle-stroke-width': 2 }}
        />
        <Layer
          id="cluster"
          type="circle"
          filter={['has', 'point_count']}
          paint={{ 'circle-radius': 20, 'circle-color': colors.primary, 'circle-stroke-color': colors.surface2White, 'circle-stroke-width': 2 }}
        />
        <Layer
          id="cluster-count"
          type="symbol"
          filter={['has', 'point_count']}
          layout={{
            'icon-image': ['case', ['<', ['get', 'point_count'], 100], ['concat', 'count-', ['to-string', ['get', 'point_count']]], 'count-99p'],
            'icon-size': COUNT_ICON_SCALE,
            'icon-allow-overlap': true,
            'icon-ignore-placement': true,
          }}
        />
        <Layer
          id="animal-selected"
          type="circle"
          filter={['all', ['!', ['has', 'point_count']], ['==', ['get', 'id'], selectedId ?? '']]}
          paint={{ 'circle-radius': 24, 'circle-color': colors.surface2White, 'circle-opacity': 0.85, 'circle-stroke-color': colors.ink, 'circle-stroke-width': 3 }}
        />
        <Layer
          id="animal-icon"
          type="symbol"
          filter={['!', ['has', 'point_count']]}
          layout={{
            'icon-image': ['get', 'icon'],
            'icon-size': ICON_SCALE,
            'icon-allow-overlap': true,
            'icon-ignore-placement': true,
            // with overlap allowed a HIGHER key is drawn on top: an animal outside its fence is never hidden under another
            'symbol-sort-key': ['case', ['==', ['get', 'out'], 1], 1, 0],
          }}
          paint={{ 'icon-opacity': ['case', ['==', ['get', 'uncertain'], 1], 0.5, 1] }}
        />
      </GeoJSONSource>
    ),
    // onAnimalPress reads everything through `live`, so it is deliberately not a dependency
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [gj.collection, cluster, selectedId, colors.primary, colors.ink, colors.signalMap, colors.surface2White],
  );
  // names: not with many animals (clustered) and not without glyphs; of overlapping names the one outside the fence is placed first
  const animalNames = useMemo(
    () =>
      textOk && !cluster ? (
        <GeoJSONSource id="animal-labels" data={gj.collection as never}>
          <Layer
            id="animal-name"
            type="symbol"
            layout={{
              'text-field': ['get', 'label'],
              'text-font': ['case', ['==', ['get', 'uncertain'], 1], FONT_ITALIC, FONT_REGULAR] as never,
              'text-size': 12,
              'text-anchor': 'top',
              'text-offset': [0, 1.1],
              'text-optional': true,
              'text-allow-overlap': false,
              'symbol-sort-key': ['case', ['==', ['get', 'out'], 1], 0, 1], // placement priority: a LOWER key wins
            }}
            paint={{ 'text-color': colors.ink, 'text-halo-color': colors.surface2White, 'text-halo-width': 1.5, 'text-opacity': ['case', ['==', ['get', 'uncertain'], 1], 0.75, 1] }}
          />
        </GeoJSONSource>
      ) : null,
    [gj.collection, cluster, textOk, colors.ink, colors.surface2White],
  );

  const nativeInset = useMemo(() => ({ top: Math.round(insets.top), right: Math.round(insets.right), bottom: Math.round(insets.bottom), left: Math.round(insets.left) }), [insets.top, insets.right, insets.bottom, insets.left]);
  const mapStyle = useMemo(() => (fallback ? fallbackStyle(colors.surface1) : STYLE_URL), [fallback, colors.surface1]);
  const initial = useMemo(
    () => (lastCam.current ? { center: lastCam.current.center, zoom: lastCam.current.zoom } : { center: DEFAULT_CENTER, zoom: DEFAULT_ZOOM }),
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
        attribution
        attributionPosition={{ bottom: Math.round(insets.bottom + 8), right: 8 }}
        touchRotate={false}
        touchPitch={false}
        onDidFinishLoadingStyle={onStyleLoaded}
        onDidFinishLoadingMap={onStyleLoaded}
        onDidFailLoadingMap={onFailed}
        onRegionDidChange={(e) => {
          const v = e.nativeEvent;
          if (isLngLat(v.center?.[0], v.center?.[1]) && Number.isFinite(v.zoom)) lastCam.current = { center: [v.center[0], v.center[1]], zoom: v.zoom };
          // only the user's own gesture stops the automatic fit; a camera move made by the app does not
          if (v.userInteraction) fitState.current.userMoved = true;
        }}
        onPress={(e) => placeAt((e.nativeEvent as { lngLat?: unknown }).lngLat)}
        onLongPress={(e) => placeAt((e.nativeEvent as { lngLat?: unknown }).lngLat)}
      >
        <Camera ref={cameraRef} initialViewState={initial} minZoom={3} maxZoom={18} />
        <Images images={ICONS} />
        {fenceLayers}
        {fenceNames}
        {animalLayers}
        {animalNames}
      </Map>
    </View>
  );
});

export default MapSurface;
