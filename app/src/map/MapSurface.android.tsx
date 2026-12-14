// The native surface: MapLibre (@maplibre/maplibre-react-native 11.5.2). Read-only: no location, no offline packs, no editing.
// Animals and fences are local GeoJSON built by the pure converters; the tile provider receives only the style/tile/glyph requests.
import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Camera, GeoJSONSource, Images, Layer, Map } from '@maplibre/maplibre-react-native';
import type { CameraRef, GeoJSONSourceRef, MapRef } from '@maplibre/maplibre-react-native';
import { useTheme } from '../theme/scale';
import { animalsToGeoJSON, fencesToGeoJSON, herdBounds, isLngLat, shouldCluster } from './geojson';
import { BASE_TIMEOUT_MS, STYLE_URL, baseMapNext, fallbackStyle, type BaseEvent } from './baseMap';
import { clampZoom, fitPadding, shouldFit } from './camera';
import type { BaseMapState, MapSurfaceHandle, MapSurfaceProps } from './types';

// Aktau; shown only until the first data arrives
const DEFAULT_CENTER: [number, number] = [51.157, 43.65];
const DEFAULT_ZOOM = 13;
/** an animal icon is a 64 px image drawn at this scale */
const ICON_SCALE = 0.42;
/** the finger target around a drawn animal (dp): 24 each side of the centre, so a 27 dp icon is still a 48 dp target */
const HITBOX = { top: 24, right: 24, bottom: 24, left: 24 };

const ICONS = {
  'animal-circle': require('../../assets/map/animal-circle.png'),
  'animal-diamond': require('../../assets/map/animal-diamond.png'),
  'animal-triangle': require('../../assets/map/animal-triangle.png'),
  'animal-square': require('../../assets/map/animal-square.png'),
};

export const MapSurface = forwardRef<MapSurfaceHandle, MapSurfaceProps>(function MapSurface(props, ref) {
  const { animals, fences, selectedId, insets, scopeKey, placing, draggableIds, onSelectAnimal, onPlace, onBaseState, onCapabilities, onSkipped, onUsable, labels } = props;
  const { colors } = useTheme();
  const mapRef = useRef<MapRef>(null);
  const cameraRef = useRef<CameraRef>(null);
  const animalsSrc = useRef<GeoJSONSourceRef>(null);

  const gj = useMemo(() => animalsToGeoJSON(animals), [animals]);
  const fj = useMemo(() => fencesToGeoJSON(fences), [fences]);
  const drawn = gj.collection.features.length;
  const cluster = shouldCluster(drawn);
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
    // a style that never answers: the screen is told, and the data is drawn on the plain background meanwhile
    timer.current = setTimeout(() => {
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

  const onLoaded = () => {
    setMapReady(true);
    if (!fallbackRef.current) {
      clearTimer();
      baseEvent('loaded');
    }
  };
  const onFailed = () => {
    if (fallbackRef.current) return;
    clearTimer();
    baseEvent('failed');
    setMapReady(false);
    setFallback(true);
    setMapKey((k) => k + 1);
  };
  // ---- the camera --------------------------------------------------------------------------------------------
  const fit = useCallback(
    (duration: number) => {
      if (!bounds) return;
      cameraRef.current?.fitBounds(bounds, { padding: fitPadding(insets), duration });
    },
    [bounds, insets],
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

  useImperativeHandle(
    ref,
    () => ({
      showHerd() {
        fitState.current.userMoved = false;
        fit(400);
      },
      zoomBy(delta: number) {
        mapRef.current?.getZoom().then((z) => {
          if (Number.isFinite(z)) cameraRef.current?.zoomTo(clampZoom(z + delta), { duration: 250 });
        });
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

  // ---- taps --------------------------------------------------------------------------------------------------
  const live = useRef({ placing, selectedId, draggableIds, onPlace, onSelectAnimal });
  live.current = { placing, selectedId, draggableIds, onPlace, onSelectAnimal };
  // a tap places only in the explicit mode; a long press also places the selected demo animal
  const placeTarget = (longPress: boolean) =>
    live.current.placing ?? (longPress && live.current.selectedId && live.current.draggableIds.has(live.current.selectedId) ? live.current.selectedId : null);

  // a tap on an animal selects it; a tap on a cluster zooms into it (the press does not also reach the map)
  const onAnimalPress = (e: { stopPropagation?: () => void; nativeEvent: { features?: { properties?: Record<string, unknown> | null; geometry?: { type?: string; coordinates?: unknown } }[]; lngLat?: unknown } }) => {
    e.stopPropagation?.();
    const f = e.nativeEvent.features?.[0];
    const p = f?.properties;
    if (!p) return;
    if (typeof p.cluster_id === 'number') {
      const c = f?.geometry?.type === 'Point' && Array.isArray(f.geometry.coordinates) ? f.geometry.coordinates : null;
      const lng = c?.[0];
      const lat = c?.[1];
      if (!isLngLat(lng, lat)) return;
      animalsSrc.current?.getClusterExpansionZoom(p.cluster_id).then((z) => {
        if (Number.isFinite(z)) cameraRef.current?.easeTo({ center: [lng as number, lat as number], zoom: clampZoom(z + 0.5), duration: 350 });
      });
      return;
    }
    if (typeof p.id === 'string') live.current.onSelectAnimal(p.id);
  };
  // an explicit placement: a tap in "place here" mode, or a long press for the selected demo animal; the coordinate is validated first
  const placeAt = (lngLat: unknown, longPress: boolean) => {
    const target = placeTarget(longPress);
    if (!target || !Array.isArray(lngLat)) return;
    const [lng, lat] = lngLat as [unknown, unknown];
    if (!isLngLat(lng, lat)) return;
    live.current.onPlace(target, lat as number, lng as number);
  };

  // ---- drawing -----------------------------------------------------------------------------------------------
  const fenceLayers = useMemo(
    () => (
      <GeoJSONSource id="fences" data={fj.collection as never}>
        <Layer id="fence-fill" type="fill" paint={{ 'fill-color': colors.primary, 'fill-opacity': 0.14 }} />
        <Layer id="fence-line" type="line" paint={{ 'line-color': colors.ink, 'line-width': 2.5 }} />
        <Layer
          id="fence-name"
          type="symbol"
          layout={{ 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Bold'], 'text-size': 12, 'symbol-placement': 'point', 'text-optional': true }}
          paint={{ 'text-color': colors.ink, 'text-halo-color': colors.surface2White, 'text-halo-width': 1.5 }}
        />
      </GeoJSONSource>
    ),
    [fj.collection, colors.primary, colors.ink, colors.surface2White],
  );

  const animalLayers = useMemo(
    () => (
      <GeoJSONSource
        // the source is rebuilt only when clustering is switched on or off, never on a plain refresh
        key={cluster ? 'animals-clustered' : 'animals-plain'}
        ref={animalsSrc}
        id="animals"
        data={gj.collection as never}
        cluster={cluster}
        clusterRadius={48}
        clusterMaxZoom={16}
        clusterProperties={{ outside: ['max', ['get', 'out']] }}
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
            'text-field': ['case', ['==', ['get', 'outside'], 1], ['concat', ['get', 'point_count_abbreviated'], ' !'], ['get', 'point_count_abbreviated']],
            'text-font': ['Noto Sans Bold'],
            'text-size': 14,
            'text-allow-overlap': true,
          }}
          paint={{ 'text-color': colors.onPrimary }}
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
            'symbol-sort-key': ['case', ['==', ['get', 'out'], 1], 0, 1],
            'text-field': ['get', 'label'],
            'text-font': ['case', ['==', ['get', 'uncertain'], 1], ['literal', ['Noto Sans Italic']], ['literal', ['Noto Sans Regular']]],
            'text-size': 12,
            'text-anchor': 'top',
            'text-offset': [0, 1.1],
            'text-optional': true,
            'text-allow-overlap': false,
          }}
          paint={{
            'icon-opacity': ['case', ['==', ['get', 'uncertain'], 1], 0.5, 1],
            'text-color': colors.ink,
            'text-halo-color': colors.surface2White,
            'text-halo-width': 1.5,
            'text-opacity': ['case', ['==', ['get', 'uncertain'], 1], 0.75, 1],
          }}
        />
      </GeoJSONSource>
    ),
    // onAnimalPress reads everything through `live`, so it is deliberately not a dependency
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [gj.collection, cluster, selectedId, colors.primary, colors.ink, colors.signalMap, colors.surface2White, colors.onPrimary],
  );

  const mapStyle = useMemo(() => (fallback ? fallbackStyle(colors.surface1) : STYLE_URL), [fallback, colors.surface1]);
  const initial = useMemo(
    () => (lastCam.current ? { center: lastCam.current.center, zoom: lastCam.current.zoom } : { center: DEFAULT_CENTER, zoom: DEFAULT_ZOOM }),
    // a new key means a new native map: take the camera we left at that moment
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mapKey],
  );

  return (
    <View style={StyleSheet.absoluteFill} accessibilityLabel={labels.surface}>
      <Map
        key={mapKey}
        style={StyleSheet.absoluteFill}
        mapStyle={mapStyle as never}
        logo={false}
        compass={false}
        scaleBar={false}
        // the attribution button is the provider's required credit: kept above the sheet, never covered by it
        attribution
        attributionPosition={{ bottom: insets.bottom + 8, right: 8 }}
        touchRotate={false}
        touchPitch={false}
        onDidFinishLoadingMap={onLoaded}
        onDidFailLoadingMap={onFailed}
        onRegionDidChange={(e) => {
          const v = e.nativeEvent;
          if (isLngLat(v.center?.[0], v.center?.[1]) && Number.isFinite(v.zoom)) lastCam.current = { center: [v.center[0], v.center[1]], zoom: v.zoom };
          // only the user's own gesture stops the automatic fit; a camera move made by the app does not
          if (v.userInteraction) fitState.current.userMoved = true;
        }}
        onPress={(e) => placeAt((e.nativeEvent as { lngLat?: unknown }).lngLat, false)}
        onLongPress={(e) => placeAt((e.nativeEvent as { lngLat?: unknown }).lngLat, true)}
        ref={mapRef}
      >
        <Camera ref={cameraRef} initialViewState={initial} minZoom={3} maxZoom={18} />
        <Images images={ICONS} />
        {fenceLayers}
        {animalLayers}
      </Map>
    </View>
  );
});

export default MapSurface;
