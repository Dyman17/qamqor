import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, LayoutChangeEvent, PanResponder, Pressable, ScrollView } from 'react-native';
import Svg, { Polygon, Text as SvgText } from 'react-native-svg';
import { Gear } from 'phosphor-react-native/lib/module/icons/Gear';
import { useTheme, Theme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { api } from '../services/api';
import { errorTx } from '../services/errors';
import { useLoad } from '../state/useLoad';
import { useSession } from '../state/session';
import { StateBox } from '../components';
import type { Tx } from '../i18n/types';
import { tx } from '../i18n/translate';
import { responseDetails } from '../services/simText';
import { Animal, CollarResponseDto } from '../types';
import { PositionsBanner } from './PositionsBanner';
import { useTopPad } from '../state/useTopPad';
import { columnStyle } from '../navigation/layout';
import { useLayout } from '../navigation/useLayout';
import { buildProjection, project, unprojectSafe, type Area } from './mapGeometry';
import { placeAllowed } from './placeGuard';
import { countKind, countNote, countText } from '../state/countState';
import { mapBack } from '../navigation/backLevels';
import { useHardwareBack } from '../state/useHardwareBack';
import { nextSheetState, normalizeSheet, sheetMaxHeight, type SheetState } from '../navigation/mapSheet';
import { CaretDown } from 'phosphor-react-native/lib/module/icons/CaretDown';
import { CaretUp } from 'phosphor-react-native/lib/module/icons/CaretUp';

const PAD = 36;
// default view when the farm has no pen and no positions: Aktau (assumption from the contract), ~600 x 400 m
const DEFAULT_CENTER = { lat: 43.65, lng: 51.157 };
const DEFAULT_HALF_LAT = 0.0018; // ~200 m
const DEFAULT_HALF_LNG = 0.0037; // ~300 m at this latitude

interface MarkerProps {
  x: number;
  y: number;
  label: string;
  fill: string;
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
/** a marker's tappable box: a real 48 dp (was 44) */
const MARKER_TOUCH = 48;

const DraggableMarker: React.FC<MarkerProps> = (props) => {
  const { x, y, label, fill, selected, draggable, styles, selectedColor } = props;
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
          styles.markerInnerOut,
          { backgroundColor: fill },
          selected && { borderColor: selectedColor, borderWidth: 4 },
          draggable && drag && { transform: [{ scale: 1.4 }] },
        ]}
      />
      <Text style={styles.markerText} numberOfLines={1}>{label}</Text>
    </View>
  );
};

export const MapScreen: React.FC<{ navigation: any }> = ({ navigation }) => {
  const t = useTheme();
  const { t: tr, tx: txt } = useI18n();
  const { colors, typography, hit, fs, spacing } = t;
  const styles = useMemo(() => createStyles(t), [t]);
  const topPad = useTopPad();
  const { farm, farmId, memberships, changeFarm, dataMode, isOwner, user } = useSession();
  const animals = useLoad(() => api.getAnimals(), navigation);
  const pens = useLoad(() => api.getGeofences(), navigation);
  const gateways = useLoad(() => api.getGateways().catch(() => null), navigation);
  const layout = useLayout();
  const rail = layout.navKind === 'rail';
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [sheetH, setSheetH] = useState(0);
  const [sheetRaw, setSheetRaw] = useState<SheetState>('peek');
  const sheet = normalizeSheet(sheetRaw, layout.lowHeight);
  // the map fills the whole area and the sheet lies over it: the part where things are placed is what the top bar and the sheet leave free
  const insetTop = topPad + t.sizes.fab + spacing.sm;
  const visibleH = Math.max(0, box.h - insetTop - sheetH);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [override, setOverride] = useState<Record<string, { x: number; y: number }>>({});
  const [note, setNote] = useState<{ text?: Tx; sent?: Pick<CollarResponseDto, 'zone' | 'sound' | 'vibrate'>; error?: boolean } | null>(null);

  const list = animals.data ?? [];
  // unknown is not zero: a dash until a successful response, "outdated" after a failed refresh
  const kind = countKind(animals);
  const cNote = countNote(kind);
  const cnt = (n: number) => countText(kind, n);
  const counts = {
    danger: list.filter((a) => a.status === 'danger').length,
    noPen: list.filter((a) => !a.penId).length,
    offline: list.filter((a) => a.status === 'offline').length,
  };
  const online = list.length - counts.offline;
  const pillText = kind === 'loading' || kind === 'unavailable' ? '—' : `${online}/${list.length}`;
  const pilot = dataMode === 'MANUAL' && isOwner;
  const unplaced = pilot ? list.filter((a) => a.isDemo && (a.lat == null || a.lng == null)) : [];
  const selected: Animal | undefined = list.find((a) => a.id === selectedId);
  // what a drop / tap may rely on is read at the moment of the call, not from a closure of an earlier render
  const liveRef = useRef<{ farmId: string | null; isOwner: boolean; dataMode: typeof dataMode; animals: Animal[] | null }>({ farmId, isOwner, dataMode, animals: animals.data });
  liveRef.current = { farmId, isOwner, dataMode, animals: animals.data };
  // an obsolete selection goes away when the herd, the farm, the mode or the account changes
  useEffect(() => {
    setSelectedId(null);
    setOverride({});
  }, [farmId, user?.id]);
  useEffect(() => {
    if (selectedId && (!pilot || (animals.data && !animals.data.some((a) => a.id === selectedId && a.isDemo)))) setSelectedId(null);
  }, [selectedId, pilot, animals.data]);
  useHardwareBack(navigation, () => {
    const d = mapBack(selectedId, sheet === 'expanded');
    if (d === 'clearSelection') setSelectedId(null);
    else if (d === 'collapseSheet') setSheetRaw(nextSheetState(sheet, layout.lowHeight));
    return d !== 'leave';
  });

  const area: Area = useMemo(() => ({ w: box.w, top: insetTop, h: visibleH }), [box.w, insetTop, visibleH]);
  const scene = useMemo(() => {
    if (box.w === 0 || !pens.data || !animals.data) return null;
    const penRings = pens.data.map((p) => {
      const ring = (p.polygon?.coordinates?.[0] ?? []).map(([lng, lat]) => ({ lat, lng }));
      return { id: p.id, name: p.name, isDemo: p.isDemo, ring };
    });
    const located = list.filter((a) => a.lat != null && a.lng != null);
    const penPts = penRings.flatMap((r) => r.ring);

    // In pilot mode the view is fixed to the pens (plus a margin) so markers do not jump after a drop.
    const pts: { lat: number; lng: number }[] = pilot && penPts.length > 0 ? [...penPts] : [...penPts];
    if (!(pilot && penPts.length > 0)) located.forEach((a) => pts.push({ lat: a.lat as number, lng: a.lng as number }));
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
    if (pilot) {
      // 35 % margin on every side: room to drag an animal outside the border
      const mLat = (maxLat - minLat || 1e-4) * 0.35;
      const mLng = (maxLng - minLng || 1e-4) * 0.35;
      minLat -= mLat; maxLat += mLat; minLng -= mLng; maxLng += mLng;
    }
    // no projection (too little room left above the sheet): nothing is placed and no coordinate is ever computed
    const proj = buildProjection({ minLat, maxLat, minLng, maxLng }, area, PAD);
    if (!proj) return { proj: null, pens: [], animals: [], empty: false };

    return {
      proj,
      pens: penRings.map((r) => ({ ...r, xy: r.ring.map((q) => project(proj, q.lat, q.lng)) })),
      animals: located.map((a) => ({ a, ...project(proj, a.lat as number, a.lng as number) })),
      empty: penPts.length === 0 && located.length === 0,
    };
  }, [pens.data, animals.data, list, box.w, box.h, area, pilot]);

  const onLayout = (e: LayoutChangeEvent) => setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height });

  // convert a screen point to lat/lng and send it as a demo telemetry ping
  const place = async (animalId: string, x: number, y: number) => {
    const started = farmId;
    if (!scene || !started || !placeAllowed(liveRef.current, animalId, started)) {
      setSelectedId(null);
      return;
    }
    const pt = unprojectSafe(scene.proj, area, x, y);
    if (!pt) {
      setNote({ text: tx('map.place.invalid'), error: true });
      return;
    }
    const { lat, lng } = pt;
    setOverride((o) => ({ ...o, [animalId]: { x, y } }));
    setNote(null);
    try {
      const r = await api.simTelemetry(started, { animalId, lat, lng });
      if (liveRef.current.farmId !== started) return; // the farm changed while the request was on its way
      // keep the collar answer itself: the sentence is built at render, so a language switch re-words it
      setNote({ sent: { zone: r.zone, sound: r.sound, vibrate: r.vibrate } });
      await animals.reload();
    } catch (e) {
      setNote({ text: errorTx(e), error: true });
    } finally {
      setOverride((o) => {
        const { [animalId]: _drop, ...rest } = o;
        return rest;
      });
    }
  };

  const onCanvasPress = (e: any) => {
    if (!pilot || !selectedId) return;
    place(selectedId, e.nativeEvent.locationX, e.nativeEvent.locationY);
  };

  const markerFill = (a: Animal) =>
    a.status === 'danger' ? colors.signalMap : a.status === 'offline' ? colors.offline : a.status === 'warning' ? colors.warning : colors.okDot;

  const farmLabel = farm?.farmName ?? tr('map.farmDefault');
  return (
    <View style={styles.container}>
      <View style={[styles.topbar, { top: topPad }]}>
        <TouchableOpacity
          style={styles.farmButton}
         
          disabled={memberships.length < 2}
          onPress={changeFarm}
          accessibilityLabel={memberships.length < 2 ? farmLabel : tr('map.farmButton', { name: farmLabel })}
        >
          <Text style={styles.farmName} numberOfLines={1}>{farmLabel}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.connPill} onPress={() => navigation.navigate('Herd')}>
          <View style={styles.sdot} />
          <Text style={styles.connText} accessibilityLabel={cNote ? `${pillText}, ${tr(cNote)}` : undefined}>{pillText}</Text>
        </TouchableOpacity>
        {/* with the rail, Settings is its bottom cell: one entry, not two */}
        {!rail && (
          <TouchableOpacity style={styles.gearButton} accessibilityLabel={tr('settings.title')} onPress={() => navigation.navigate('Settings')}>
            <Gear color={colors.ink} size={fs(20)} weight="regular" />
          </TouchableOpacity>
        )}
      </View>

      <View style={[styles.mapCanvas, { paddingTop: insetTop, paddingBottom: sheetH }]} onLayout={onLayout}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onCanvasPress} accessibilityLabel={tr('nav.map')} />
        <Svg width={box.w} height={box.h} style={StyleSheet.absoluteFill} pointerEvents="none">
          {(scene?.pens ?? []).map((p) => (
            <React.Fragment key={p.id}>
              <Polygon
                points={p.xy.map((q) => `${q.x},${q.y}`).join(' ')}
                fill={colors.mapFillActive}
                stroke={colors.mapLine}
                strokeWidth={1.5}
              />
              {p.xy.length > 0 && (
                <SvgText x={p.xy[0].x + 4} y={p.xy[0].y - 6} fill={colors.mapLine} fontSize={fs(11)}>
                  {p.isDemo ? tr('map.demoName', { name: p.name }) : p.name}
                </SvgText>
              )}
            </React.Fragment>
          ))}
        </Svg>

        {(scene?.animals ?? []).map(({ a, x, y }) => {
          const o = override[a.id];
          const canDrag = pilot && a.isDemo && !!scene?.proj;
          return (
            <DraggableMarker
              key={a.id}
              x={o ? o.x : x}
              y={o ? o.y : y}
              label={a.isDemo ? tr('map.demoName', { name: a.name }) : a.name}
              fill={markerFill(a)}
              selected={a.id === selectedId}
              draggable={canDrag}
              maxX={box.w}
              maxY={box.h}
              styles={styles}
              selectedColor={colors.signalMap}
              // the spoken name carries the demo flag too, like the drawn label
              accessibilityLabel={canDrag ? tr('map.markerDrag', { name: a.isDemo ? tr('map.demoName', { name: a.name }) : a.name }) : a.isDemo ? tr('map.demoName', { name: a.name }) : a.name}
              onTap={() => (canDrag ? setSelectedId(a.id === selectedId ? null : a.id) : navigation.navigate('Profile', { animalId: a.id }))}
              onDrop={(nx, ny) => {
                setSelectedId(a.id);
                place(a.id, nx, ny);
              }}
            />
          );
        })}

        <StateBox
          loading={(animals.loading && !animals.data) || (pens.loading && !pens.data)}
          error={animals.error || pens.error}
          onRetry={() => { animals.reload(); pens.reload(); }}
        />
        {!animals.loading && !animals.error && scene?.empty && !pilot && (
          <Text style={[typography.caption, { color: colors.mapLine }]}>{tr('map.empty')}</Text>
        )}
        {pilot && scene && !scene.proj && (
          <Text accessibilityLiveRegion="polite" style={[typography.caption, styles.hint, { bottom: sheetH + spacing.sm }]}>{tr('map.tooSmall')}</Text>
        )}
        {pilot && (!scene || scene.proj) && (
          <Text style={[typography.caption, styles.hint, { bottom: sheetH + spacing.sm }]}>
            {selected ? tr('map.hint.selected', { name: selected.name }) : tr('map.hint.drag')}
          </Text>
        )}
      </View>

      <View pointerEvents="box-none" style={styles.sheetDock}>
      <View style={[styles.sheet, { maxHeight: sheetMaxHeight(sheet, layout.h) }]} onLayout={(e) => setSheetH(e.nativeEvent.layout.height)}>
      {/* the handle is decoration; the real control is this labelled button */}
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={tr(sheet === 'expanded' ? 'map.sheet.collapse' : 'map.sheet.expand')}
        accessibilityState={{ expanded: sheet === 'expanded' }}
        aria-expanded={sheet === 'expanded'}
        onPress={() => setSheetRaw(nextSheetState(sheet, layout.lowHeight))}
        style={[styles.sheetHeader, sheet === 'collapsed' && { height: layout.sheet.collapsedRow, paddingTop: 0 }]}
      >
        {sheet !== 'collapsed' && <View style={styles.sheetHandle} importantForAccessibility="no" accessibilityElementsHidden />}
        <View style={styles.sheetHeaderRow}>
          <Text style={[typography.caption, { color: colors.ink, flex: 1 }]} numberOfLines={1}>
            {sheet === 'collapsed' ? `${cnt(counts.danger)} ${tr('map.tile.out')} · ${cnt(counts.noPen)} ${tr('map.tile.noPen')} · ${cnt(counts.offline)} ${tr('map.tile.offline')}${kind === 'outdated' ? ` · ${tr('count.outdated')}` : ''}` : tr('map.sheet.title')}
          </Text>
          {sheet === 'expanded' ? <CaretDown color={colors.ink} size={fs(20)} /> : <CaretUp color={colors.ink} size={fs(20)} />}
        </View>
      </TouchableOpacity>
      {sheet !== 'collapsed' && (
      <ScrollView bounces={false} showsVerticalScrollIndicator={sheet === 'expanded'} contentContainerStyle={styles.sheetContent}>
        {!animals.loading && !animals.error && <PositionsBanner animals={list} gateways={gateways.data ?? null} />}
        {pilot && (
          <View style={{ gap: spacing.sm }}>
            {unplaced.length > 0 && (
              <>
                <Text style={[typography.caption, { color: colors.ink2 }]}>{tr('map.unplaced')}</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }}>
                  {unplaced.map((a) => (
                    <TouchableOpacity
                      key={a.id}
                      style={[styles.chip, a.id === selectedId && styles.chipActive]}
                     
                      onPress={() => setSelectedId(a.id === selectedId ? null : a.id)}
                      accessibilityRole="button"
                    >
                      <Text style={[styles.chipText, a.id === selectedId && styles.chipTextActive]}>{a.name}</Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              </>
            )}
            <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' }}>
              <TouchableOpacity style={styles.btnSmall} onPress={() => navigation.navigate('AddAnimal')} accessibilityRole="button">
                <Text style={styles.btnSmallText}>{tr('herd.add')}</Text>
              </TouchableOpacity>
              {selected && (
                <TouchableOpacity style={[styles.btnSmall, styles.btnSmallSecondary]} onPress={() => navigation.navigate('Profile', { animalId: selected.id })} accessibilityRole="button">
                  <Text style={[styles.btnSmallText, { color: colors.ink }]}>{tr('common.profile')}</Text>
                </TouchableOpacity>
              )}
            </View>
            {note && <Text style={[typography.caption, { color: note.error ? colors.signal : colors.ok }]}>{note.sent ? tr('sim.sent', { details: responseDetails(tr, note.sent) }) : note.text ? txt(note.text) : ''}</Text>}
          </View>
        )}
        {cNote && <Text accessibilityLiveRegion="polite" style={[typography.caption, { color: colors.ink2 }]}>{tr(cNote)}</Text>}
        <View style={styles.summaryRow}>
          <TouchableOpacity style={[styles.sumTile, styles.sumTileDanger]} onPress={() => navigation.navigate('Herd')}>
            <Text style={[styles.tileNumber, kind !== 'known' && { opacity: 0.6 }]} accessibilityLabel={cNote ? `${cnt(counts.danger)} ${tr('map.tile.out')}, ${tr(cNote)}` : undefined}>{cnt(counts.danger)}</Text>
            <Text style={styles.tileLabel}>{tr('map.tile.out')}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.sumTile} onPress={() => navigation.navigate('Herd')}>
            <Text style={[styles.tileNumber, kind !== 'known' && { opacity: 0.6 }]} accessibilityLabel={cNote ? `${cnt(counts.noPen)} ${tr('map.tile.noPen')}, ${tr(cNote)}` : undefined}>{cnt(counts.noPen)}</Text>
            <Text style={styles.tileLabel}>{tr('map.tile.noPen')}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.sumTile} onPress={() => navigation.navigate('Herd')}>
            <Text style={[styles.tileNumber, kind !== 'known' && { opacity: 0.6 }]} accessibilityLabel={cNote ? `${cnt(counts.offline)} ${tr('map.tile.offline')}, ${tr(cNote)}` : undefined}>{cnt(counts.offline)}</Text>
            <Text style={styles.tileLabel}>{tr('map.tile.offline')}</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
      )}
      </View>
      </View>
    </View>
  );
};

const createStyles = ({ colors, spacing, radius, typography, sizes, sz, fs, lh, hairline }: Theme) =>
  StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.surface0,
  },
  topbar: {
    position: 'absolute',
    left: spacing.lg,
    right: spacing.lg,
    zIndex: 10,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  farmButton: {
    backgroundColor: colors.surfaceGlass,
    minHeight: sizes.touch, minWidth: sizes.touch,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  farmName: {
    ...typography.bodyL,
    fontSize: fs(14),
  },
  connPill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surfaceGlass,
    minHeight: sizes.touch, minWidth: sizes.touch,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    gap: spacing.xs,
  },
  sdot: {
    width: sz(8),
    height: sz(8),
    borderRadius: sz(4),
    backgroundColor: colors.okDot,
  },
  connText: {
    ...typography.caption,
    color: colors.ink,
    fontWeight: '600',
  },
  gearButton: {
    width: sizes.fab,
    height: sizes.fab,
    borderRadius: sizes.fab / 2,
    backgroundColor: colors.surfaceGlass,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mapCanvas: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: colors.markerCasing,
    justifyContent: 'center',
    alignItems: 'center',
  },
  penNorthern: {
    position: 'absolute',
    top: '25%',
    left: '20%',
    width: sz(220),
    height: sz(140),
    borderWidth: 1.5,
    borderColor: colors.mapLine,
    backgroundColor: colors.mapFill,
    borderRadius: radius.md,
    padding: spacing.xs,
  },
  penSouthern: {
    position: 'absolute',
    bottom: '25%',
    left: '30%',
    width: sz(200),
    height: sz(120),
    borderWidth: 1.5,
    borderColor: colors.mapLine,
    backgroundColor: colors.mapFillActive,
    borderRadius: radius.md,
    padding: spacing.xs,
  },
  penLabel: {
    ...typography.caption,
    color: colors.mapLine,
  },
  hint: { position: 'absolute', bottom: spacing.sm, left: spacing.lg, right: spacing.lg, color: colors.mapLine, textAlign: 'center' },
  chip: { minHeight: sizes.touch, minWidth: sizes.touch, justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: radius.pill, backgroundColor: colors.surface2 },
  chipActive: { backgroundColor: colors.primary },
  chipText: { ...typography.caption, color: colors.ink },
  chipTextActive: { color: colors.onPrimary, fontWeight: '700' },
  btnSmall: { minHeight: sizes.btnCompact, minWidth: sizes.touch, paddingHorizontal: spacing.md, backgroundColor: colors.primary, borderRadius: radius.sm, justifyContent: 'center' },
  btnSmallSecondary: { backgroundColor: colors.surface2, borderWidth: 1, borderColor: colors.borderSubtle },
  btnSmallText: { ...typography.caption, color: colors.onPrimary, fontWeight: '600' },
  marker: {
    position: 'absolute',
    width: MARKER_TOUCH,
    height: MARKER_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
  markerInnerOut: {
    width: sz(16),
    height: sz(16),
    borderRadius: sz(8),
    backgroundColor: colors.signalMap,
    borderWidth: 2.5,
    borderColor: colors.mapLine,
  },
  markerText: {
    ...typography.caption,
    fontSize: fs(11),
    color: colors.mapLine,
    marginTop: sz(2),
  },
  sheet: {
    // wide windows: the summary sheet is a 480 dp column in the middle, never a stretched bar
    ...columnStyle('form'),
    backgroundColor: colors.surface1,
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    borderTopWidth: 1,
    borderColor: colors.borderSubtle,
    overflow: 'hidden',
  },
  sheetDock: { position: 'absolute', left: 0, right: 0, bottom: 0, alignItems: 'center' },
  sheetContent: { padding: spacing.lg, gap: spacing.md },
  sheetHeader: { minHeight: sizes.touch, minWidth: sizes.touch, justifyContent: 'center', paddingHorizontal: spacing.lg, paddingTop: spacing.xs },
  sheetHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: sizes.touch },
  sheetHandle: {
    width: sz(36),
    height: sz(4),
    borderRadius: sz(2),
    backgroundColor: colors.ink3,
    alignSelf: 'center',
    marginBottom: spacing.xs,
  },
  summaryRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  sumTile: {
    flex: 1,
    backgroundColor: colors.surface2,
    borderRadius: radius.md,
    padding: spacing.md,
    alignItems: 'center',
  },
  sumTileDanger: {
    backgroundColor: colors.surface2White,
  },
  tileNumber: {
    ...typography.display,
    color: colors.primary,
  },
  tileLabel: {
    ...typography.caption,
    color: colors.ink2,
    marginTop: spacing.xs,
  },
  actionRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  btn: {
    flex: 1,
    minHeight: sizes.btn, minWidth: sizes.touch,
    borderRadius: radius.btn,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnPrimary: {
    backgroundColor: colors.primary,
  },
  btnPrimaryText: {
    ...typography.bodyL,
    color: colors.onPrimary,
  },
  btnSecondary: {
    backgroundColor: colors.surface2,
  },
  btnSecondaryText: {
    ...typography.bodyL,
    color: colors.ink,
  },
});

