// The SVG scheme: no tiles, no map module. It is the surface of the web export and the fallback when the native module is absent.
// Everything it draws goes through the same validated GeoJSON converters as the native surface, so a bad record is skipped here too.
import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, PanResponder, Pressable, LayoutChangeEvent } from 'react-native';
import Svg, { Polygon, Text as SvgText } from 'react-native-svg';
import { useTheme, Theme } from '../theme/scale';
import { buildProjection, project, unprojectSafe, type Area } from '../screens/mapGeometry';
import { animalsToGeoJSON, fencesToGeoJSON } from './geojson';
import { StatusMark } from '../components';
import type { MapSurfaceHandle, MapSurfaceProps } from './types';

const PAD = 36;
// default view when there is no fence and no position: Aktau (assumption from the contract), ~600 x 400 m
const DEFAULT_CENTER = { lat: 43.65, lng: 51.157 };
const DEFAULT_HALF_LAT = 0.0018;
const DEFAULT_HALF_LNG = 0.0037;
/** a marker's tappable box: a real 48 dp */
const MARKER_TOUCH = 48;

interface MarkerProps {
  x: number;
  y: number;
  label: string;
  status: string;
  fill: string;
  dim: boolean;
  selected: boolean;
  draggable: boolean;
  maxX: number;
  maxY: number;
  onTap: () => void;
  onDrop: (x: number, y: number) => void;
  styles: ReturnType<typeof createStyles>;
  selectedColor: string;
  accessibilityLabel: string;
}

// A marker that follows the finger while dragged (PanResponder); a short touch is a tap.
const DraggableMarker: React.FC<MarkerProps> = (props) => {
  const { x, y, label, status, fill, dim, selected, draggable, styles, selectedColor } = props;
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const live = useRef(props);
  live.current = props;
  const start = useRef({ x: 0, y: 0 });

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        start.current = { x: live.current.x, y: live.current.y };
      },
      onPanResponderMove: (_, g) => {
        if (live.current.draggable) setDrag({ x: start.current.x + g.dx, y: start.current.y + g.dy });
      },
      onPanResponderRelease: (_, g) => {
        const moved = Math.hypot(g.dx, g.dy) > 6;
        setDrag(null);
        if (live.current.draggable && moved) {
          const nx = Math.max(0, Math.min(live.current.maxX, start.current.x + g.dx));
          const ny = Math.max(0, Math.min(live.current.maxY, start.current.y + g.dy));
          live.current.onDrop(nx, ny);
        } else {
          live.current.onTap();
        }
      },
      onPanResponderTerminate: () => setDrag(null),
    }),
  ).current;

  const px = drag ? drag.x : x;
  const py = drag ? drag.y : y;
  return (
    <View
      {...pan.panHandlers}
      accessible
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel}
      style={[styles.marker, { left: px - MARKER_TOUCH / 2, top: py - MARKER_TOUCH / 2 }, drag ? { zIndex: 5 } : null]}
    >
      <View
        style={[
          styles.markerRing,
          selected && { borderColor: selectedColor, borderWidth: 3 },
          draggable && drag && { transform: [{ scale: 1.4 }] },
        ]}
      >
        <View style={dim ? { opacity: 0.55 } : null}>
          <StatusMark status={status} color={fill} size={styles.markerSize.width} />
        </View>
      </View>
      {/* the name sits under the marker in a box wider than the touch box, so it is not cut to the same prefix for every animal;
          a position that is old or unconfirmed is set in italics as well as dimmed */}
      <View pointerEvents="none" style={styles.markerLabelBox}>
        <Text style={[styles.markerText, dim && styles.markerTextDim]} numberOfLines={1}>{label}</Text>
      </View>
    </View>
  );
};

export const MapSurface = forwardRef<MapSurfaceHandle, MapSurfaceProps>(function MapSurface(props, ref) {
  const { animals, fences, selectedId, insets, placing, draggableIds, fixedView, onSelectAnimal, onPlace, onBaseState, onUsable, onCapabilities, onSkipped, labels } = props;
  const t = useTheme();
  const { colors, fs } = t;
  const styles = useMemo(() => createStyles(t), [t]);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [override, setOverride] = useState<Record<string, { x: number; y: number }>>({});
  const live = useRef({ onPlace, onSelectAnimal });
  live.current = { onPlace, onSelectAnimal };

  // this surface has no camera and no tiles; the buttons and the background notice do not apply
  useImperativeHandle(ref, () => ({ showHerd() {}, zoomBy() {}, retryBase() {} }), []);
  useEffect(() => {
    onCapabilities({ zoom: false, tiles: false });
    onBaseState('ready');
  }, [onCapabilities, onBaseState]);

  const gj = useMemo(() => animalsToGeoJSON(animals), [animals]);
  const fj = useMemo(() => fencesToGeoJSON(fences), [fences]);
  useEffect(() => {
    onSkipped({ animals: gj.skipped, fences: fj.skipped });
  }, [gj.skipped, fj.skipped, onSkipped]);
  const byId = useMemo(() => new Map(animals.map((a) => [a.id, a])), [animals]);

  const area: Area = useMemo(() => ({ w: box.w, top: insets.top, h: Math.max(0, box.h - insets.top - insets.bottom) }), [box.w, box.h, insets.top, insets.bottom]);

  const scene = useMemo(() => {
    if (box.w === 0) return null;
    const fenceRings = fj.collection.features.map((f) => ({
      id: f.properties.id,
      label: f.properties.label,
      ring: f.geometry.coordinates[0].map(([lng, lat]) => ({ lat, lng })),
    }));
    const located = gj.collection.features.map((f) => ({ id: f.properties.id, lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }));
    const fencePts = fenceRings.flatMap((r) => r.ring);
    // fixed view (pilot): the fences plus a margin, so markers do not jump after a drop
    const pts: { lat: number; lng: number }[] = [...fencePts];
    if (!(fixedView && fencePts.length > 0)) located.forEach((a) => pts.push({ lat: a.lat, lng: a.lng }));
    if (pts.length === 0) {
      pts.push(
        { lat: DEFAULT_CENTER.lat - DEFAULT_HALF_LAT, lng: DEFAULT_CENTER.lng - DEFAULT_HALF_LNG },
        { lat: DEFAULT_CENTER.lat + DEFAULT_HALF_LAT, lng: DEFAULT_CENTER.lng + DEFAULT_HALF_LNG },
      );
    }
    let minLat = Math.min(...pts.map((p) => p.lat));
    let maxLat = Math.max(...pts.map((p) => p.lat));
    let minLng = Math.min(...pts.map((p) => p.lng));
    let maxLng = Math.max(...pts.map((p) => p.lng));
    if (fixedView) {
      const mLat = (maxLat - minLat || 1e-4) * 0.35;
      const mLng = (maxLng - minLng || 1e-4) * 0.35;
      minLat -= mLat; maxLat += mLat; minLng -= mLng; maxLng += mLng;
    }
    // no projection (too little room above the sheet): nothing is placed and no coordinate is ever computed
    const proj = buildProjection({ minLat, maxLat, minLng, maxLng }, area, PAD);
    if (!proj) return { proj: null, fences: [], animals: [] };
    return {
      proj,
      fences: fenceRings.map((r) => ({ ...r, xy: r.ring.map((q) => project(proj, q.lat, q.lng)) })),
      animals: located.map((a) => ({ id: a.id, ...project(proj, a.lat, a.lng) })),
    };
  }, [fj, gj, box.w, area, fixedView]);

  useEffect(() => {
    if (box.w > 0) onUsable(!!scene?.proj);
  }, [box.w, scene?.proj, onUsable]);

  // a drop or a tap becomes a coordinate only through unprojectSafe; the override keeps the marker where it was dropped until the reload
  const place = (animalId: string, x: number, y: number) => {
    const pt = scene?.proj ? unprojectSafe(scene.proj, area, x, y) : null;
    if (!pt) {
      live.current.onSelectAnimal(null);
      return;
    }
    setOverride((o) => ({ ...o, [animalId]: { x, y } }));
    // the marker stays where it was dropped until the request is over (the reload has brought the real position, or it failed)
    Promise.resolve(live.current.onPlace(animalId, pt.lat, pt.lng)).finally(() =>
      setOverride((o) => {
        const { [animalId]: _drop, ...rest } = o;
        return rest;
      }),
    );
  };

  const onCanvasPress = (e: any) => {
    const target = placing ?? (selectedId && draggableIds.has(selectedId) ? selectedId : null);
    if (!target) return;
    place(target, e.nativeEvent.locationX, e.nativeEvent.locationY);
  };

  const fillOf = (s: string) => (s === 'danger' ? colors.signalMap : s === 'offline' ? colors.offline : s === 'warning' ? colors.warning : colors.okDot);

  return (
    <View
      style={StyleSheet.absoluteFill}
      onLayout={(e: LayoutChangeEvent) => setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}
    >
      <Pressable style={StyleSheet.absoluteFill} onPress={onCanvasPress} accessibilityLabel={labels.surface} />
      <Svg width={box.w} height={box.h} style={StyleSheet.absoluteFill} pointerEvents="none">
        {(scene?.fences ?? []).map((p) => (
          <React.Fragment key={p.id}>
            <Polygon points={p.xy.map((q) => `${q.x},${q.y}`).join(' ')} fill={colors.mapFillActive} stroke={colors.mapLine} strokeWidth={1.5} />
            {p.xy.length > 0 && (
              <SvgText x={p.xy[0].x + 4} y={p.xy[0].y - 6} fill={colors.mapLine} fontSize={fs(11)}>
                {p.label}
              </SvgText>
            )}
          </React.Fragment>
        ))}
      </Svg>
      {(scene?.animals ?? []).map(({ id, x, y }) => {
        const a = byId.get(id);
        if (!a) return null;
        const o = override[id];
        const canDrag = draggableIds.has(id) && !!scene?.proj;
        return (
          <DraggableMarker
            key={id}
            x={o ? o.x : x}
            y={o ? o.y : y}
            label={a.label}
            status={a.status}
            fill={fillOf(a.status)}
            dim={a.confidence !== 'fresh'}
            selected={id === selectedId}
            draggable={canDrag}
            maxX={box.w}
            maxY={box.h}
            styles={styles}
            selectedColor={colors.signalMap}
            accessibilityLabel={a.a11y}
            onTap={() => onSelectAnimal(id === selectedId ? null : id)}
            onDrop={(nx, ny) => {
              onSelectAnimal(id);
              place(id, nx, ny);
            }}
          />
        );
      })}
    </View>
  );
});

const createStyles = ({ colors, spacing, typography, sz, fs }: Theme) => ({
  ...StyleSheet.create({
    marker: { position: 'absolute', width: MARKER_TOUCH, height: MARKER_TOUCH, alignItems: 'center', justifyContent: 'center' },
    markerRing: { borderRadius: sz(12), borderWidth: 3, borderColor: 'transparent', padding: 1 },
    markerText: { ...typography.caption, fontSize: fs(11), color: colors.mapLine, textAlign: 'center' },
    markerLabelBox: { position: 'absolute', top: '50%', left: -sz(40), width: MARKER_TOUCH + sz(80), marginTop: sz(11) },
    markerTextDim: { fontStyle: 'italic' },
  }),
  markerSize: { width: sz(18) },
});

export default MapSurface;
