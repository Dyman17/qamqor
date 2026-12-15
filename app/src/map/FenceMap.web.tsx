// The plain scheme under the fence editor: no tiles, a quiet ground, a camera that pans by dragging the empty map. It is the surface of
// the web export (the picture harness) and the fallback when the native module is absent.
import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { LayoutChangeEvent, PanResponder, StyleSheet, View } from 'react-native';
import { useTheme } from '../theme/scale';
import { clampZoom, fitCam, panned, type Cam } from '../fence/camera';
import { FenceCanvas } from './FenceCanvas';
import type { FenceMapHandle, FenceMapProps } from './fenceMapTypes';

export const FenceMap = forwardRef<FenceMapHandle, FenceMapProps>(function FenceMap(props, ref) {
  const { fitPoints, fitKey, fallbackCenter, onCenter, onClear, surfaceLabel, onBaseState } = props;
  const { colors } = useTheme();
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<{ center: [number, number]; zoom: number } | null>(null);
  const live = useRef({ view, box, fitPoints, fallbackCenter, onClear, pad: props.fitPad ?? 56 });
  live.current = { view, box, fitPoints, fallbackCenter, onClear, pad: props.fitPad ?? 56 };
  const start = useRef<Cam | null>(null);

  const doFit = () => {
    const l = live.current;
    if (l.box.w < 10 || l.box.h < 10) return;
    const c = fitCam(l.fitPoints, l.box.w, l.box.h, live.current.pad, l.fallbackCenter);
    setView({ center: c.center, zoom: c.zoom });
  };
  useImperativeHandle(ref, () => ({
    zoomBy(d: number) {
      setView((v) => (v ? { ...v, zoom: clampZoom(v.zoom + d) } : v));
    },
    fit: doFit,
  }));
  // the first fit once the size is known, and again whenever the key changes
  useEffect(() => {
    doFit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey, box.w > 10 && box.h > 10]);
  useEffect(() => {
    onBaseState?.('ready');
  }, [onBaseState]);

  const cam: Cam | null = useMemo(() => (view && box.w > 0 ? { center: view.center, zoom: view.zoom, w: box.w, h: box.h } : null), [view, box.w, box.h]);
  useEffect(() => {
    if (cam) onCenter(cam.center);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cam?.center[0], cam?.center[1]]);

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, g) => Math.hypot(g.dx, g.dy) > 4,
      onPanResponderTerminationRequest: () => true,
      onPanResponderGrant: () => {
        const l = live.current;
        start.current = l.view ? { center: l.view.center, zoom: l.view.zoom, w: l.box.w, h: l.box.h } : null;
      },
      onPanResponderMove: (_, g) => {
        const s = start.current;
        if (s) {
          const m = panned(s, g.dx, g.dy);
          setView({ center: m.center, zoom: m.zoom });
        }
      },
      onPanResponderRelease: (_, g) => {
        if (Math.hypot(g.dx, g.dy) < 6) live.current.onClear();
      },
    }),
  ).current;

  return (
    <View
      accessibilityLabel={surfaceLabel}
      style={[StyleSheet.absoluteFill, { backgroundColor: colors.mapLand }]}
      onLayout={(e: LayoutChangeEvent) => setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}
      {...pan.panHandlers}
    >
      <FenceCanvas {...props} cam={cam} />
    </View>
  );
});

export default FenceMap;
