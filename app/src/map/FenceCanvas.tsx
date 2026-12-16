// What the fence editor draws over a map (next.md 1.3): the border being drawn (dashed = not saved), the thin border the server has,
// numbered discs, the crosshair and the dotted "what will happen" lines. Shared by the plain scheme and the native map: it only needs a
// Cam (fence/camera.ts) and draws in pixels. Touch: a tap on a disc selects, only the SELECTED disc follows a finger, the rest of the
// surface is the map's own (the parent pans it).
import React, { useMemo, useRef } from 'react';
import { PanResponder, Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line, Polygon, Polyline } from 'react-native-svg';
import { WarningCircle } from 'phosphor-react-native/lib/module/icons/WarningCircle';
import { useTheme } from '../theme/scale';
import { StatusMark } from '../components';
import { fromPx, toPx, type Cam } from '../fence/camera';
import { edgeEnds, nearestEdge, type Pt } from '../fence/geometry';

export interface FenceAnimal {
  id: string;
  lng: number;
  lat: number;
  status: string;
}

export interface FenceCanvasProps {
  cam: Cam | null;
  points: Pt[];
  selected: number | null;
  badPoints: number[];
  badEdges: number[];
  /** the border the server has (open ring); drawn thin under a draft that differs */
  serverRing: Pt[] | null;
  animals: FenceAnimal[];
  /** false: a view only (read-only fence, the review mini-map): no discs to touch, no crosshair */
  editable: boolean;
  crosshair: boolean;
  /** the draft is drawn as the "not saved" dashed line; false draws it as a plain saved border */
  dashed?: boolean;
  /** false: no numbered discs (the small review map shows only the lines) */
  discs?: boolean;
  /** the screen-reader name of a point */
  pointLabel: (i: number) => string;
  onSelect: (i: number) => void;
  onDragStart: (i: number) => void;
  onDragMove: (pt: Pt) => void;
  onDragEnd: () => void;
  onDragCancel: () => void;
  testIDPrefix?: string;
}

const DISC = 28;
const DISC_SEL = 40;
const DOT = 8;
const TOUCH = 56;
const CROSS = 64;
const NUM_GAP = 28;

/** where two segments cross (planar, in pixels), or null */
function crossing(a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }, d: { x: number; y: number }) {
  const r = { x: b.x - a.x, y: b.y - a.y };
  const s = { x: d.x - c.x, y: d.y - c.y };
  const den = r.x * s.y - r.y * s.x;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((c.x - a.x) * s.y - (c.y - a.y) * s.x) / den;
  const u = ((c.x - a.x) * r.y - (c.y - a.y) * r.x) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? { x: a.x + t * r.x, y: a.y + t * r.y } : null;
}

/** the lines of the "what will happen" preview: from the crosshair to the two ends of the side a new point goes into, or to the neighbours of the selected point */
export function previewEnds(points: ReadonlyArray<Pt>, selected: number | null, at: Pt): Pt[] {
  const n = points.length;
  if (selected !== null) {
    if (n < 2) return [];
    const prev = points[(selected - 1 + n) % n];
    const next = points[(selected + 1) % n];
    return n === 2 ? [points[1 - selected]] : [prev, next];
  }
  if (n === 0) return [];
  if (n < 3) return [points[n - 1]];
  const ne = nearestEdge(points, at);
  const ends = ne ? edgeEnds(points, ne.edge) : null;
  return ends ? [ends[0], ends[1]] : [];
}

const Disc: React.FC<{
  x: number;
  y: number;
  index: number;
  selected: boolean;
  bad: boolean;
  dot: boolean;
  label: string;
  editable: boolean;
  live: React.MutableRefObject<FenceCanvasProps>;
  cam: Cam;
  testID: string;
}> = ({ x, y, index, selected, bad, dot, label, editable, live, cam, testID }) => {
  const { colors, typography } = useTheme();
  const start = useRef({ x: 0, y: 0 });
  const camRef = useRef(cam);
  camRef.current = cam;
  const geom = useRef({ x, y });
  geom.current = { x, y };
  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => live.current.selected === index,
        onStartShouldSetPanResponderCapture: () => live.current.selected === index,
        onMoveShouldSetPanResponder: () => live.current.selected === index,
        onMoveShouldSetPanResponderCapture: () => live.current.selected === index,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          start.current = { ...geom.current };
          live.current.onDragStart(index);
        },
        onPanResponderMove: (_, g) => {
          const p = fromPx(camRef.current, start.current.x + g.dx, start.current.y + g.dy);
          if (p) live.current.onDragMove(p);
        },
        onPanResponderRelease: (_, g) => {
          if (Math.hypot(g.dx, g.dy) < 4) live.current.onDragCancel();
          else live.current.onDragEnd();
        },
        onPanResponderTerminate: () => live.current.onDragCancel(),
      }),
    [index, live],
  );
  const size = selected ? DISC_SEL : dot ? DOT : DISC;
  const bg = selected ? colors.primary : colors.surface0;
  const edge = bad ? colors.danger : selected ? colors.surface0 : colors.ink;
  return (
    <View
      {...(selected && editable ? pan.panHandlers : {})}
      style={{ position: 'absolute', left: x - TOUCH / 2, top: y - TOUCH / 2, width: TOUCH, height: TOUCH, zIndex: selected ? 4 : 3 }}
    >
      <Pressable
        testID={testID}
        onPress={editable ? () => live.current.onSelect(index) : undefined}
        // a point that cannot be edited (the pen of a viewer) is only read out: it is not a button
        accessibilityRole={editable ? 'button' : 'text'}
        accessibilityLabel={label}
        accessibilityState={editable ? { selected } : undefined}
        style={{ width: TOUCH, height: TOUCH, alignItems: 'center', justifyContent: 'center' }}
      >
        {selected ? <View pointerEvents="none" style={{ position: 'absolute', width: DISC_SEL + 8, height: DISC_SEL + 8, borderRadius: (DISC_SEL + 8) / 2, backgroundColor: colors.surface0 }} /> : null}
        <View
          pointerEvents="none"
          style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: dot ? colors.ink : bg, borderWidth: dot ? 1 : selected ? 0 : bad ? 3 : 2, borderColor: dot ? colors.surface0 : edge, alignItems: 'center', justifyContent: 'center' }}
        >
          {dot ? null : <Text style={[typography.caption, selected ? { fontSize: 14, lineHeight: 20, color: colors.onPrimary } : { color: bad ? colors.danger : colors.ink }]}>{index + 1}</Text>}
        </View>
      </Pressable>
    </View>
  );
};

export const FenceCanvas: React.FC<FenceCanvasProps> = (props) => {
  const { cam, points, selected, badPoints, badEdges, serverRing, animals, editable, crosshair, dashed = true } = props;
  const { colors } = useTheme();
  const live = useRef(props);
  live.current = props;
  const n = points.length;

  const px = useMemo(() => (cam ? points.map((p) => toPx(cam, p)) : []), [cam, points]);
  const server = useMemo(() => (cam && serverRing && serverRing.length >= 2 ? serverRing.map((p) => toPx(cam, p)) : []), [cam, serverRing]);
  const dense = useMemo(
    () => px.map((p, i) => px.some((q, j) => j !== i && Math.hypot(q.x - p.x, q.y - p.y) < NUM_GAP)),
    [px],
  );
  const pts = (list: { x: number; y: number }[]) => list.map((q) => `${q.x},${q.y}`).join(' ');

  if (!cam || cam.w === 0) return null;
  const centre = { x: cam.w / 2, y: cam.h / 2 };
  const at = cam.center;
  const ends = editable && crosshair ? previewEnds(points, selected, at) : [];
  const dotted = ends.map((e) => toPx(cam, e));
  // the two crossing sides and the place where they cross
  let cross: { x: number; y: number } | null = null;
  const edgePair = badEdges.length === 2 && n >= 4 ? badEdges : null;
  if (edgePair) {
    const seg = (e: number) => [px[e], px[(e + 1) % n]] as const;
    const [a, b] = seg(edgePair[0]);
    const [c, d] = seg(edgePair[1]);
    if (a && b && c && d) cross = crossing(a, b, c, d);
  }
  const draftShown = n >= 2;
  const differs = !!serverRing && server.length >= 2;
  const ink = colors.ink;
  return (
    <>
      <Svg width={cam.w} height={cam.h} style={StyleSheet.absoluteFill} pointerEvents="none">
        {differs ? (
          <>
            <Polygon points={pts(server)} fill="none" stroke={colors.surface0} strokeWidth={4} strokeLinejoin="round" />
            <Polygon points={pts(server)} fill="none" stroke={colors.mapLine} strokeWidth={1.5} strokeLinejoin="round" />
          </>
        ) : null}
        {draftShown ? (
          n >= 3 ? (
            <>
              <Polygon points={pts(px)} fill={ink} fillOpacity={0.06} stroke={colors.surface0} strokeWidth={5.5} strokeLinejoin="round" />
              <Polygon points={pts(px)} fill="none" stroke={ink} strokeWidth={2.5} strokeLinejoin="round" strokeDasharray={dashed ? '9 6' : undefined} />
            </>
          ) : (
            <>
              <Polyline points={pts(px)} fill="none" stroke={colors.surface0} strokeWidth={5.5} strokeLinecap="round" />
              <Polyline points={pts(px)} fill="none" stroke={ink} strokeWidth={2.5} strokeLinecap="round" strokeDasharray={dashed ? '9 6' : undefined} />
            </>
          )
        ) : null}
        {badEdges.map((e) => {
          const a = px[e];
          const b = px[(e + 1) % n];
          return a && b && n >= 3 ? <Line key={`be${e}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={colors.danger} strokeWidth={4} strokeLinecap="round" /> : null;
        })}
        {dotted.map((q, i) => (
          <React.Fragment key={`pv${i}`}>
            <Line x1={centre.x} y1={centre.y} x2={q.x} y2={q.y} stroke={colors.surface0} strokeWidth={5} strokeLinecap="round" />
            <Line x1={centre.x} y1={centre.y} x2={q.x} y2={q.y} stroke={ink} strokeWidth={2} strokeLinecap="round" strokeDasharray="1 6" />
          </React.Fragment>
        ))}
        {editable && crosshair ? (
          <>
            {[[-CROSS / 2, -6, 0, 0], [6, CROSS / 2, 0, 0]].map(([a, b], i) => (
              <React.Fragment key={`ch${i}`}>
                <Line x1={centre.x + a} y1={centre.y} x2={centre.x + b} y2={centre.y} stroke={colors.surface0} strokeWidth={6} strokeLinecap="round" />
                <Line x1={centre.x + a} y1={centre.y} x2={centre.x + b} y2={centre.y} stroke={ink} strokeWidth={2.5} strokeLinecap="round" />
                <Line x1={centre.x} y1={centre.y + a} x2={centre.x} y2={centre.y + b} stroke={colors.surface0} strokeWidth={6} strokeLinecap="round" />
                <Line x1={centre.x} y1={centre.y + a} x2={centre.x} y2={centre.y + b} stroke={ink} strokeWidth={2.5} strokeLinecap="round" />
              </React.Fragment>
            ))}
            <Circle cx={centre.x} cy={centre.y} r={3.5} fill={ink} stroke={colors.surface0} strokeWidth={1} />
          </>
        ) : null}
      </Svg>
      {animals.map((a) => {
        const q = toPx(cam, [a.lng, a.lat]);
        return (
          <View key={a.id} pointerEvents="none" style={{ position: 'absolute', left: q.x - 10, top: q.y - 10, width: 20, height: 20, alignItems: 'center', justifyContent: 'center' }}>
            <StatusMark status={a.status} size={20} map />
          </View>
        );
      })}
      {cross ? (
        <View pointerEvents="none" style={{ position: 'absolute', left: cross.x - 12, top: cross.y - 12, zIndex: 5 }}>
          <WarningCircle size={24} color={colors.danger} weight="fill" />
        </View>
      ) : null}
      {(props.discs === false ? [] : px).map((p, i) => (
        <Disc
          key={i}
          testID={`${props.testIDPrefix ?? 'fe'}-pt-${i + 1}`}
          x={p.x}
          y={p.y}
          index={i}
          selected={selected === i}
          bad={badPoints.includes(i)}
          dot={dense[i] && selected !== i}
          label={props.pointLabel(i)}
          editable={editable}
          live={live}
          cam={cam}
        />
      ))}
    </>
  );
};
