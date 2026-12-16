// The SVG scheme: no tiles, no map module. It is the surface of the web export and the fallback when the native module is absent.
// Everything it draws goes through the same validated GeoJSON converters as the native surface, so a bad record is skipped here too.
// Design v5 (system.md section 5): a quiet ground, the pen as a dark line on a white underlay, the marker of each status in its own
// shape (the animal outside the pen is the largest and drawn last), a name only for an animal in trouble and for the selected one.
import { labelCollides } from './labelFit';
import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, PanResponder, Pressable, LayoutChangeEvent } from 'react-native';
import Svg, { Circle, Polygon, Polyline, Text as SvgText } from 'react-native-svg';
import { useTheme } from '../theme/scale';
import { buildProjection, project, unprojectSafe, type Area } from '../screens/mapGeometry';
import { animalsToGeoJSON, fencesToGeoJSON } from './geojson';
import { fenceAt, trackToGeoJSON } from './trackGeo';
import { StatusMark } from '../components';
import { markerSize, markerOrder, zoomedBounds, hasPlaque } from './markers';
import type { MapSurfaceHandle, MapSurfaceProps } from './types';

/** the SVG text does not inherit the UI font: without it the browser draws a serif face */
const SVG_FONT = "Roboto, system-ui, sans-serif";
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
  dim: boolean;
  selected: boolean;
  draggable: boolean;
  maxX: number;
  maxY: number;
  onTap: () => void;
  onDrop: (x: number, y: number) => void;
  accessibilityLabel: string;
}

// A marker that follows the finger while dragged (PanResponder); a short touch is a tap.
const DraggableMarker: React.FC<MarkerProps> = (props) => {
  const { x, y, label, status, dim, selected, draggable } = props;
  const { colors, typography, radius, elevation } = useTheme();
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
  const size = markerSize(status);
  const plaque = hasPlaque(status, selected);
  const danger = status === 'danger';
  return (
    <View
      {...pan.panHandlers}
      accessible
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel}
      style={[styles.marker, { left: px - MARKER_TOUCH / 2, top: py - MARKER_TOUCH / 2 }, drag ? { zIndex: 5 } : null]}
    >
      {selected ? <View pointerEvents="none" style={[styles.halo, { backgroundColor: colors.okHalo, borderColor: colors.ok }]} /> : null}
      <View style={[dim ? { opacity: 0.55 } : null, drag ? { transform: [{ scale: 1.2 }] } : null]}>
        <StatusMark status={status} size={size} map />
      </View>
      {/* the name sits under the marker in a box wider than the touch box, so a long name is not cut to the same prefix for every animal */}
      {plaque ? (
        <View pointerEvents="none" style={[styles.plaqueBox, { top: MARKER_TOUCH / 2 + size / 2 + 2 }]}>
          <View style={{ backgroundColor: danger ? colors.danger : colors.surface0, borderRadius: radius.sm, paddingHorizontal: 8, paddingVertical: 2, maxWidth: 200, boxShadow: elevation.e1 }}>
            <Text numberOfLines={1} style={[typography.labelL, { color: danger ? colors.onPrimary : colors.ink, paddingHorizontal: 1 }, dim && { fontStyle: 'italic' }]}>{label}</Text>
          </View>
        </View>
      ) : null}
    </View>
  );
};

export const MapSurface = forwardRef<MapSurfaceHandle, MapSurfaceProps>(function MapSurface(props, ref) {
  const { animals, fences, selectedId, insets, placing, draggableIds, fixedView, onSelectAnimal, onPlace, onBaseState, onUsable, onCapabilities, onSkipped, labels, track, onSelectFence } = props;
  const { colors } = useTheme();
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [override, setOverride] = useState<Record<string, { x: number; y: number }>>({});
  // the zoom of the scheme: a power of two applied to the span around an anchor (the selected animal, else the middle of the herd)
  const [view, setView] = useState<{ level: number; anchor: { lat: number; lng: number } | null }>({ level: 0, anchor: null });
  const live = useRef({ onPlace, onSelectAnimal, selectedId });
  live.current = { onPlace, onSelectAnimal, selectedId };

  const gj = useMemo(() => animalsToGeoJSON(animals), [animals]);
  const fj = useMemo(() => fencesToGeoJSON(fences), [fences]);
  const tg = useMemo(() => (track ? trackToGeoJSON(track) : null), [track]);
  const byId = useMemo(() => new Map(animals.map((a) => [a.id, a])), [animals]);
  const posOf = useRef<Map<string, { lat: number; lng: number }>>(new Map());
  posOf.current = new Map(gj.collection.features.map((f) => [f.properties.id, { lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }]));

  useImperativeHandle(
    ref,
    () => ({
      showHerd() {
        setView({ level: 0, anchor: null });
      },
      zoomBy(delta: number) {
        setView((v) => {
          const level = Math.max(0, Math.min(4, v.level + delta));
          const sel = live.current.selectedId ? posOf.current.get(live.current.selectedId) ?? null : null;
          return { level, anchor: level === 0 ? null : (v.anchor ?? sel) };
        });
      },
      retryBase() {},
    }),
    [],
  );
  // this surface has no tiles: only the zoom applies, not the background notice
  useEffect(() => {
    onCapabilities({ zoom: true, tiles: false });
    onBaseState('ready');
  }, [onCapabilities, onBaseState]);
  useEffect(() => {
    onSkipped({ animals: gj.skipped, fences: fj.skipped });
  }, [gj.skipped, fj.skipped, onSkipped]);

  const left = Math.max(0, insets.left);
  const area: Area = useMemo(
    () => ({ w: Math.max(0, box.w - left - Math.max(0, insets.right)), top: insets.top, h: Math.max(0, box.h - insets.top - insets.bottom) }),
    [box.w, box.h, insets.top, insets.bottom, insets.right, left],
  );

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
    // the track screen: the whole track is in view too
    if (tg) for (const g of [tg.lines, tg.dots, tg.starts, tg.rings]) for (const f of g.features) for (const c of f.geometry.type === 'LineString' ? f.geometry.coordinates : [f.geometry.coordinates]) pts.push({ lat: (c as number[])[1], lng: (c as number[])[0] });
    if (pts.length === 0) {
      pts.push(
        { lat: DEFAULT_CENTER.lat - DEFAULT_HALF_LAT, lng: DEFAULT_CENTER.lng - DEFAULT_HALF_LNG },
        { lat: DEFAULT_CENTER.lat + DEFAULT_HALF_LAT, lng: DEFAULT_CENTER.lng + DEFAULT_HALF_LNG },
      );
    }
    let b = {
      minLat: Math.min(...pts.map((p) => p.lat)),
      maxLat: Math.max(...pts.map((p) => p.lat)),
      minLng: Math.min(...pts.map((p) => p.lng)),
      maxLng: Math.max(...pts.map((p) => p.lng)),
    };
    if (fixedView) {
      const mLat = (b.maxLat - b.minLat || 1e-4) * 0.35;
      const mLng = (b.maxLng - b.minLng || 1e-4) * 0.35;
      b = { minLat: b.minLat - mLat, maxLat: b.maxLat + mLat, minLng: b.minLng - mLng, maxLng: b.maxLng + mLng };
    }
    b = zoomedBounds(b, view.level, view.anchor);
    // no projection (too little room above the sheet): nothing is placed and no coordinate is ever computed
    const proj = buildProjection(b, area, PAD);
    if (!proj) return { proj: null, fences: [], animals: [], track: null };
    const at = (c: number[]) => project(proj, c[1], c[0]);
    return {
      proj,
      fences: fenceRings.map((r) => ({ ...r, xy: r.ring.map((q) => project(proj, q.lat, q.lng)) })),
      animals: located.map((a) => ({ id: a.id, ...project(proj, a.lat, a.lng) })),
      track: tg
        ? {
            lines: tg.lines.features.map((f) => ({ kind: f.properties.kind, xy: f.geometry.coordinates.map(at) })),
            dots: tg.dots.features.map((f) => at(f.geometry.coordinates)),
            starts: tg.starts.features.map((f) => at(f.geometry.coordinates)),
            rings: tg.rings.features.map((f) => at(f.geometry.coordinates)),
          }
        : null,
    };
  }, [fj, gj, tg, box.w, area, fixedView, view]);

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
    if (!target) {
      // an empty tap on a pen opens it; elsewhere it only clears the selection
      const fx = e.nativeEvent.locationX - left;
      const id = onSelectFence && scene?.proj ? fenceAt(scene.fences, fx, e.nativeEvent.locationY) : null;
      if (id) onSelectFence?.(id);
      else if (selectedId) onSelectAnimal(null);
      return;
    }
    place(target, e.nativeEvent.locationX - left, e.nativeEvent.locationY);
  };

  const ordered = useMemo(() => markerOrder((scene?.animals ?? []).map((a) => ({ ...a, status: byId.get(a.id)?.status ?? 'ok' }))), [scene, byId]);

  return (
    <View
      style={[StyleSheet.absoluteFill, { backgroundColor: colors.mapLand }]}
      onLayout={(e: LayoutChangeEvent) => setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}
    >
      <Pressable style={StyleSheet.absoluteFill} onPress={onCanvasPress} accessibilityLabel={labels.surface} />
      <View pointerEvents="box-none" style={{ position: 'absolute', top: 0, bottom: 0, left, width: area.w }}>
        <Svg width={area.w} height={box.h} style={StyleSheet.absoluteFill} pointerEvents="none">
          {(scene?.fences ?? []).map((p) => {
            const pts = p.xy.map((q) => `${q.x},${q.y}`).join(' ');
            const lp0 = labelPoint(p.xy);
            // the name is under the animals and hides when one would cover it (labelFit.ts)
            const lp = lp0 && !labelCollides(lp0, p.label, (scene?.animals ?? []).map((a) => override[a.id] ?? a)) ? lp0 : null;
            return (
              <React.Fragment key={p.id}>
                <Polygon points={pts} fill="none" stroke={colors.surface0} strokeWidth={5} strokeLinejoin="round" />
                <Polygon points={pts} fill={colors.fenceFill} stroke={colors.mapLine} strokeWidth={2.5} strokeLinejoin="round" />
                {lp ? (
                  <>
                    <SvgText x={lp.x} y={lp.y} textAnchor="middle" fill="none" stroke={colors.surface0} strokeWidth={3} fontSize={12} fontWeight="500" fontFamily={SVG_FONT}>{p.label}</SvgText>
                    <SvgText x={lp.x} y={lp.y} textAnchor="middle" fill={colors.mapLine} fontSize={12} fontWeight="500" fontFamily={SVG_FONT}>{p.label}</SvgText>
                  </>
                ) : null}
              </React.Fragment>
            );
          })}
          {(scene?.track?.lines ?? []).map((l, i) => {
            const pts = l.xy.map((q) => `${q.x},${q.y}`).join(' ');
            const out = l.kind === 'out';
            return (
              <React.Fragment key={`tl${i}`}>
                <Polyline points={pts} fill="none" stroke={colors.surface0} strokeWidth={out ? 7 : 6} strokeLinecap="round" strokeLinejoin="round" />
                <Polyline points={pts} fill="none" stroke={out ? colors.danger : colors.ink} strokeWidth={out ? 4 : 3} strokeDasharray={out ? '8 6' : undefined} strokeLinecap={out ? 'butt' : 'round'} strokeLinejoin="round" />
              </React.Fragment>
            );
          })}
          {(scene?.track?.dots ?? []).map((q, i) => (
            <Circle key={`td${i}`} cx={q.x} cy={q.y} r={3.5} fill={colors.offline} stroke={colors.surface0} strokeWidth={1} />
          ))}
          {(scene?.track?.starts ?? []).map((q, i) => (
            <Circle key={`ts${i}`} cx={q.x} cy={q.y} r={5} fill={colors.surface0} stroke={colors.ink} strokeWidth={3} />
          ))}
          {(scene?.track?.rings ?? []).map((q, i) => (
            <Circle key={`tr${i}`} cx={q.x} cy={q.y} r={5} fill={colors.surface0} stroke={colors.offline} strokeWidth={3} />
          ))}
        </Svg>
        {ordered.map(({ id, x, y }) => {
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
              dim={a.confidence !== 'fresh'}
              selected={id === selectedId}
              draggable={canDrag}
              maxX={area.w}
              maxY={box.h}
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
    </View>
  );
});

/** where the pen's name goes: the middle of the pen horizontally, near its lower edge */
function labelPoint(xy: { x: number; y: number }[]): { x: number; y: number } | null {
  if (xy.length === 0) return null;
  const xs = xy.map((p) => p.x);
  const ys = xy.map((p) => p.y);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: Math.max((minY + maxY) / 2 + 8, maxY - 18) };
}

const styles = StyleSheet.create({
  marker: { position: 'absolute', width: MARKER_TOUCH, height: MARKER_TOUCH, alignItems: 'center', justifyContent: 'center' },
  halo: { position: 'absolute', width: 56, height: 56, borderRadius: 28, borderWidth: 2 },
  plaqueBox: { position: 'absolute', left: -80, width: MARKER_TOUCH + 160, alignItems: 'center' },
});

export default MapSurface;
