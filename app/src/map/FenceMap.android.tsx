// The native map under the fence editor: MapLibre with the real background, and the drawing (FenceCanvas) laid over it in pixels from the
// camera the map reports. The map pans and pinches by itself; only the selected point follows a finger (FenceCanvas). The overlay follows
// the camera through the region events: it can trail the map by a frame during a fast pan, which is not verified on a device.
import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Camera, Map } from '@maplibre/maplibre-react-native';
import type { CameraRef } from '@maplibre/maplibre-react-native';
import { useTheme } from '../theme/scale';
import { clampZoom, fitCam, type Cam } from '../fence/camera';
import { BASE_TIMEOUT_MS, STYLE_URL, baseMapNext, fallbackStyle, type BaseEvent } from './baseMap';
import { FenceCanvas } from './FenceCanvas';
import { AttributionChip } from './AttributionChip';
import type { BaseMapState } from './types';
import type { FenceMapHandle, FenceMapProps } from './fenceMapTypes';

export const FenceMap = forwardRef<FenceMapHandle, FenceMapProps>(function FenceMap(props, ref) {
  const { fitPoints, fitKey, fallbackCenter, onCenter, onClear, surfaceLabel, onBaseState } = props;
  const { colors } = useTheme();
  const cameraRef = useRef<CameraRef>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<{ center: [number, number]; zoom: number } | null>(null);
  const [ready, setReady] = useState(false);
  const [fallback, setFallback] = useState(false);
  const [mapKey, setMapKey] = useState(0);
  const live = useRef({ view, box, fitPoints, fallbackCenter, ready, pad: props.fitPad ?? 56 });
  live.current = { view, box, fitPoints, fallbackCenter, ready, pad: props.fitPad ?? 56 };
  const baseRef = useRef<BaseMapState>('loading');
  const fallbackRef = useRef(false);
  fallbackRef.current = fallback;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const baseEvent = useCallback(
    (e: BaseEvent) => {
      const next = baseMapNext(baseRef.current, e);
      if (next !== baseRef.current) {
        baseRef.current = next;
        onBaseState?.(next);
      }
    },
    [onBaseState],
  );
  useEffect(() => {
    baseRef.current = 'loading';
    onBaseState?.('loading');
    timer.current = setTimeout(() => {
      if (baseRef.current === 'ready') return;
      baseEvent('timeout');
      if (!fallbackRef.current) {
        setReady(false);
        setFallback(true);
        setMapKey((k) => k + 1);
      }
    }, BASE_TIMEOUT_MS);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [baseEvent, onBaseState]);
  const onLoaded = () => {
    setReady(true);
    if (!fallbackRef.current) {
      if (timer.current) clearTimeout(timer.current);
      baseEvent('loaded');
    }
  };
  const onFailed = () => {
    if (fallbackRef.current || baseRef.current === 'ready') return;
    if (timer.current) clearTimeout(timer.current);
    baseEvent('failed');
    setReady(false);
    setFallback(true);
    setMapKey((k) => k + 1);
  };
  useEffect(() => {
    if (fallback) setReady(true);
  }, [fallback, mapKey]);

  const doFit = useCallback((duration: number) => {
    const l = live.current;
    if (!l.ready || l.box.w < 10 || l.box.h < 10) return;
    const c = fitCam(l.fitPoints, l.box.w, l.box.h, live.current.pad, l.fallbackCenter);
    try {
      cameraRef.current?.easeTo({ center: c.center, zoom: clampZoom(c.zoom), duration });
    } catch {
      /* the camera is not ready: the next change tries again */
    }
  }, []);
  useImperativeHandle(ref, () => ({
    zoomBy(d: number) {
      const v = live.current.view;
      if (!v) return;
      try {
        cameraRef.current?.easeTo({ center: v.center, zoom: clampZoom(v.zoom + d), duration: 250 });
      } catch {
        /* not ready */
      }
    },
    fit: () => doFit(400),
  }));
  useEffect(() => {
    doFit(0);
  }, [fitKey, ready, box.w > 10 && box.h > 10, doFit]);

  const initial = useMemo(() => {
    const c = fitCam(fitPoints, 360, 480, 56, fallbackCenter);
    return { center: c.center, zoom: c.zoom };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapKey]);

  const cam: Cam | null = useMemo(() => (view && box.w > 0 ? { center: view.center, zoom: view.zoom, w: box.w, h: box.h } : null), [view, box.w, box.h]);
  useEffect(() => {
    if (cam) onCenter(cam.center);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cam?.center[0], cam?.center[1]]);

  const mapStyle = useMemo(() => (fallback ? fallbackStyle(colors.mapLand) : STYLE_URL), [fallback, colors.mapLand]);
  const track = (e: { nativeEvent: { center?: number[]; zoom?: number } }) => {
    const v = e.nativeEvent;
    if (v.center && Number.isFinite(v.center[0]) && Number.isFinite(v.center[1]) && Number.isFinite(v.zoom)) setView({ center: [v.center[0], v.center[1]], zoom: v.zoom as number });
  };

  return (
    <View
      accessibilityLabel={surfaceLabel}
      style={StyleSheet.absoluteFill}
      onLayout={(e) => setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}
    >
      <Map
        key={mapKey}
        style={StyleSheet.absoluteFill}
        mapStyle={mapStyle as never}
        logo={false}
        compass={false}
        // no scale bar: the native one follows the phone's locale (feet and miles on an en-US phone) and RN offers no way to force metres; the editor's own line
        // "Следующая сторона: 84 м" (fence/measure) is the metric scale
        scaleBar={false}
        attribution={false}
        touchRotate={false}
        touchPitch={false}
        onDidFinishLoadingStyle={onLoaded}
        onDidFinishLoadingMap={onLoaded}
        onDidFailLoadingMap={onFailed}
        onRegionIsChanging={track as never}
        onRegionDidChange={track as never}
        onPress={() => props.onClear()}
      >
        <Camera ref={cameraRef} initialViewState={initial} minZoom={3} maxZoom={20} />
      </Map>
      <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
        <FenceCanvas {...props} cam={cam} />
      </View>
      <AttributionChip left={8} bottom={8} maxWidth={Math.max(120, box.w - 16 - (props.editable ? 80 : 0))} />
    </View>
  );
});

export default FenceMap;
