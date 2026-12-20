import { useSafeAreaInsets } from 'react-native-safe-area-context';
import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, ScrollView, LayoutChangeEvent, AppState } from 'react-native';
import { GearSix } from 'phosphor-react-native/lib/module/icons/GearSix';
import { Plus } from 'phosphor-react-native/lib/module/icons/Plus';
import { Minus } from 'phosphor-react-native/lib/module/icons/Minus';
import { CaretDown } from 'phosphor-react-native/lib/module/icons/CaretDown';
import { CornersOutIcon as CornersOut } from 'phosphor-react-native/lib/module/icons/CornersOut';
import { CaretRight } from 'phosphor-react-native/lib/module/icons/CaretRight';
import { CaretUp } from 'phosphor-react-native/lib/module/icons/CaretUp';
import { Polygon } from 'phosphor-react-native/lib/module/icons/Polygon';
import { CloudSlash } from 'phosphor-react-native/lib/module/icons/CloudSlash';
import { X } from 'phosphor-react-native/lib/module/icons/X';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { api } from '../services/api';
import { useMotion } from '../track/useMotion';
import { motionLine } from '../services/motionText';
import { errorTx } from '../services/errors';
import { useLoad } from '../state/useLoad';
import { usePolling } from '../state/usePolling';
import { serverNow } from '../services/serverClock';
import { useSession } from '../state/session';
import { StateBox, StatusMark, statusLabel } from '../components';
import type { Tx } from '../i18n/types';
import { tx } from '../i18n/translate';
import { responseDetails } from '../services/simText';
import { Animal, CollarResponseDto } from '../types';
import { PositionsBanner } from './PositionsBanner';
import { SnapshotNotice } from './SnapshotNotice';
import { useTopPad } from '../state/useTopPad';
import { useLayout } from '../navigation/useLayout';
import { placeAllowed } from './placeGuard';
import { countKind, countNote, countText } from '../state/countState';
import { mapBack } from '../navigation/backLevels';
import { useHardwareBack } from '../state/useHardwareBack';
import { nextSheetState, normalizeSheet, sheetMaxHeight, type SheetState } from '../navigation/mapSheet';
import { toMapAnimals, toMapFences } from '../map/convert';
import { positionConfidence } from '../map/confidence';
import { isLngLat } from '../map/geojson';
import { outsideFrom, outsideReliable, type OutsideInfo } from '../map/outside';
import { outsideLine } from '../services/outsideText';
import type { BaseMapState, MapSurfaceHandle } from '../map/types';
import { Banner, Button, Chip, Divider, FreshLine, IconButton, ListRow, Touch } from '../ui';
import { BIG_FONT } from '../ui/Rows';
import { useFontScale } from '../ui/useFontScale';
import { combineMeta, freshWords, freshnessOf, relativeTimeAllowed } from '../state/freshness';
import { penDelivery } from '../services/delivery';
import { nameList, outAnimals, summaryCounts } from './mapSummary';
import { sortHerd } from './herdRows';

// The map surface is loaded only when this screen is shown, so the native map module is not evaluated at startup. If it is
// missing (or fails to load) the SVG scheme takes its place: animals and fences stay visible.
const NativeSurface = React.lazy(() => import('../map/MapSurface').catch(() => import('../map/MapSurface.web')));
const SchemeSurface = React.lazy(() => import('../map/MapSurface.web'));

class SurfaceBoundary extends React.Component<{ fallback: React.ReactNode; children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

const NO_IDS: ReadonlySet<string> = new Set();
/** the confidence of a position is re-judged this often (a collar that goes quiet turns "stale" without any new data) */
const NOW_TICK_MS = 60000;
/** the farm panel and the summary column of a wide window (system.md 5) */
/** the side panel of a wide window: 440 dp at 1280 wide (the summary line and the pen row are one line each), at most 42 % of the window */
const panelWidth = (w: number): number => Math.min(440, Math.round(w * 0.42));
const PANEL_MARGIN = 24;

export const MapScreen: React.FC<{ navigation: any; route?: any }> = ({ navigation, route }) => {
  const t = useTheme();
  const { t: tr, tx: txt, fmt } = useI18n();
  const { colors, typography, radius, elevation } = t;
  const topPad = useTopPad(8);
  const statusH = useSafeAreaInsets().top;
  const { farm, farmId, memberships, changeFarm, dataMode, isOwner, canEditBoundaries, user } = useSession();
  const animals = useLoad(() => api.getAnimals(), navigation, undefined, { snapshot: 'animals' });
  const pens = useLoad(() => api.getGeofences(), navigation, undefined, { snapshot: 'geofences' });
  // a failed read is NOT "no bases": getGateways itself answers null for an old server without the route
  const gateways = useLoad(() => api.getGateways(), navigation, undefined, { snapshot: 'gateways' });
  // the collars carry the delivery of the border; a failed read is never "all delivered"
  const collars = useLoad(() => api.getCollars(), navigation);
  usePolling(navigation, [animals.poll, pens.poll, collars.poll]);
  const layout = useLayout();
  const PANEL_W = panelWidth(layout.w);
  const wide = layout.navKind === 'rail';
  const margin = wide ? PANEL_MARGIN : 16;
  const [sheetH, setSheetH] = useState(0);
  // the height of the screen's own box (the window minus the tab bar): the control column is kept under the farm bar and its notices by THIS, not by the window
  const [areaH, setAreaH] = useState(0);
  // the peek sheet is at most half the window; at a large system font it is a third (the rest scrolls): the map keeps room for the herd and the pen
  const peekCap = Math.floor(layout.h * (useFontScale() >= BIG_FONT ? 0.35 : 0.5));
  // the real height of the sheet's content: the peek state is as tall as its content (up to half the window), so nothing is cut by the sheet edge
  const [bodyH, setBodyH] = useState(0);
  const [sheetRaw, setSheetRaw] = useState<SheetState>('peek');
  const sheet = normalizeSheet(sheetRaw, layout.lowHeight);
  // the map fills the whole area and the sheet (or the panel) lies over it: the camera keeps the herd out of what covers it
  // the farm panel and, while one is shown, the notice under it (no background, lost connection): the camera keeps the herd out from under both
  const [topStackH, setTopStackH] = useState(56);
  const topCover = topPad + Math.max(56, topStackH) + 8;
  const insets = useMemo(
    () => (wide ? { top: topPad, right: 0, bottom: 0, left: PANEL_MARGIN + PANEL_W + 16 } : { top: topCover + 8, right: 0, bottom: sheetH, left: 0 }),
    [wide, topPad, topCover, sheetH, PANEL_W],
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [placeMode, setPlaceMode] = useState(false);
  const [note, setNote] = useState<{ text?: Tx; sent?: Pick<CollarResponseDto, 'zone' | 'sound' | 'vibrate'>; error?: boolean } | null>(null);
  const surfaceRef = useRef<MapSurfaceHandle>(null);
  const [baseState, setBaseState] = useState<BaseMapState>('loading');
  const [caps, setCaps] = useState({ zoom: false, tiles: false });
  const [usable, setUsable] = useState(true);
  const [skipped, setSkipped] = useState({ animals: 0, fences: 0 });
  const onSkipped = useCallback((n: { animals: number; fences: number }) => setSkipped((p) => (p.animals === n.animals && p.fences === n.fences ? p : n)), []);
  const [now, setNow] = useState(() => serverNow());
  useEffect(() => {
    const id = setInterval(() => setNow(serverNow()), NOW_TICK_MS);
    // back from the background: the interval did not run there, so the ages shown are stale until this (usePolling refreshes the data at once)
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') setNow(serverNow());
    });
    return () => {
      clearInterval(id);
      sub.remove();
    };
  }, []);

  const list = useMemo(() => animals.data ?? [], [animals.data]);
  const fresh = freshnessOf(combineMeta([animals.meta, pens.meta]), now);
  const rel = relativeTimeAllowed(fresh);
  const ago = (iso: string | null) => (rel ? fmt.ago(iso) : fmt.stamp(iso));
  const freshText = freshWords(fresh, tr, fmt, 'line');
  const deviating = useMemo(() => {
    if (!pens.data || !animals.data || !collars.data) return null;
    // the SAME numbers as the pen screen: collars that confirmed the border / all collars in pens (sum over the pens)
    const all = pens.data.map((p) => penDelivery(animals.data!.filter((a) => a.penId === p.id), collars.data, now));
    return { confirmed: all.reduce((n, d) => n + d.confirmed, 0), total: all.reduce((n, d) => n + d.total, 0) };
  }, [pens.data, animals.data, collars.data, now]);
  // unknown is not zero: a dash until a successful response, "outdated" after a failed refresh
  const kind = countKind(animals);
  const cNote = countNote(kind);
  const cnt = (n: number) => countText(kind, n);
  const out = useMemo(() => outAnimals(list), [list]);
  const sc = useMemo(() => summaryCounts(list, now), [list, now]);
  const counts = { danger: sc.out, noPen: sc.noPen, offline: sc.offline };
  const online = sc.online;
  const pilot = dataMode === 'MANUAL' && isOwner;
  const unplaced = pilot ? list.filter((a) => a.isDemo && (a.lat == null || a.lng == null)) : [];
  const selected: Animal | undefined = list.find((a) => a.id === selectedId);
  const selectedPlaceable = pilot && !!selected?.isDemo;
  // what a drop / tap may rely on is read at the moment of the call, not from a closure of an earlier render
  const liveRef = useRef<{ farmId: string | null; isOwner: boolean; dataMode: typeof dataMode; animals: Animal[] | null }>({ farmId, isOwner, dataMode, animals: animals.data });
  liveRef.current = { farmId, isOwner, dataMode, animals: animals.data };

  const clearSelection = useCallback(() => {
    setSelectedId(null);
    setPlaceMode(false);
  }, []);
  // an obsolete selection goes away when the farm or the account changes, or when its animal is gone / no longer placeable
  useEffect(() => {
    clearSelection();
  }, [farmId, user?.id, clearSelection]);
  useEffect(() => {
    if (selectedId && animals.data && !animals.data.some((a) => a.id === selectedId)) clearSelection();
  }, [selectedId, animals.data, clearSelection]);
  useEffect(() => {
    if (placeMode && !selectedPlaceable) setPlaceMode(false);
  }, [placeMode, selectedPlaceable]);
  // "На карте" in a profile: this animal is selected here (the route parameter is consumed once its animal is in the list)
  const focusId: string | undefined = route?.params?.focusAnimalId;
  useEffect(() => {
    if (!focusId || !animals.data) return;
    if (animals.data.some((a) => a.id === focusId)) setSelectedId(focusId);
    navigation.setParams?.({ focusAnimalId: undefined });
  }, [focusId, animals.data, navigation]);
  useHardwareBack(navigation, () => {
    const d = mapBack(selectedId, sheet === 'expanded');
    if (d === 'clearSelection') clearSelection();
    else if (d === 'collapseSheet') setSheetRaw(nextSheetState(sheet, layout.lowHeight));
    return d !== 'leave';
  });

  const demoName = useCallback((name: string, isDemo: boolean) => (isDemo ? tr('map.demoName', { name }) : name), [tr]);
  const mapAnimals = useMemo(
    () =>
      toMapAnimals(list, now, {
        label: (a) => demoName(a.name, a.isDemo),
        a11y: (a, c) => {
          const name = demoName(a.name, a.isDemo);
          const status = statusLabel(tr, a.status);
          return c === 'stale' ? tr('map.a11y.stale', { name, status }) : c === 'unconfirmed' ? tr('map.a11y.unconfirmed', { name, status }) : tr('map.a11y.animal', { name, status });
        },
      }),
    [list, now, demoName, tr],
  );
  const mapFences = useMemo(() => toMapFences(pens.data ?? [], (p) => demoName(p.name, p.isDemo)), [pens.data, demoName]);
  // how far from its pen an animal outside it stands, and on which side: only for a position that can be trusted (a fresh collar report) and with a pen to measure from
  const outsideOf = useCallback(
    (a: Animal): OutsideInfo | null => {
      if (a.status !== 'danger' || a.lat == null || a.lng == null || !outsideReliable(positionConfidence(a, now))) return null;
      const own = a.penId ? mapFences.filter((f) => f.id === a.penId) : [];
      return outsideFrom({ lat: a.lat, lng: a.lng }, own.length ? own : mapFences);
    },
    [mapFences, now],
  );
  const draggableIds = useMemo(() => (pilot ? new Set(list.filter((a) => a.isDemo).map((a) => a.id)) : NO_IDS), [pilot, list]);
  const scopeKey = `${user?.id ?? ''}:${farmId ?? ''}`;
  const surfaceLabels = useMemo(() => ({ zoomIn: tr('map.ctl.zoomIn'), zoomOut: tr('map.ctl.zoomOut'), showHerd: tr('map.ctl.showHerd'), surface: tr('nav.map'), attribution: tr('map.attribution') }), [tr]);

  const onSelectAnimal = useCallback(
    (id: string | null) => {
      if (id == null) {
        clearSelection();
        return;
      }
      setSelectedId(id);
      setPlaceMode(false);
      // the sheet already shows the selection: in a normal window it is the peek state, in a low one its one row names the animal
    },
    [clearSelection],
  );

  // a coordinate arrives here already validated by the surface; every guard is checked again at this moment
  const place = useCallback(
    async (animalId: string, lat: number, lng: number) => {
      const started = liveRef.current.farmId;
      if (!started || !placeAllowed(liveRef.current, animalId, started)) {
        clearSelection();
        return;
      }
      if (!isLngLat(lng, lat)) {
        setNote({ text: tx('map.place.invalid'), error: true });
        return;
      }
      setNote(null);
      setPlaceMode(false);
      try {
        const r = await api.simTelemetry(started, { animalId, lat, lng });
        if (liveRef.current.farmId !== started) return; // the farm changed while the request was on its way
        // keep the collar answer itself: the sentence is built at render, so a language switch re-words it
        setNote({ sent: { zone: r.zone, sound: r.sound, vibrate: r.vibrate } });
        await animals.reload();
      } catch (e) {
        setNote({ text: errorTx(e), error: true });
      }
    },
    [animals, clearSelection],
  );

  const openPen = useCallback((id: string) => navigation.navigate('Pen', { penId: id }), [navigation]);
  const reloadAll = () => {
    animals.reload();
    pens.reload();
    collars.reload();
  };
  const farmLabel = farm?.farmName ?? tr('map.farmDefault');
  const empty = !!pens.data && !!animals.data && mapFences.every((f) => f.ring.length === 0) && mapAnimals.every((a) => a.lat == null || a.lng == null);
  // nothing at all on the farm: said plainly, not as "no data"
  const emptyFarm = !!pens.data && !!animals.data && pens.data.length === 0 && animals.data.length === 0;
  const emptyText = !animals.loading && !animals.error && !pens.error && empty && (!pilot || emptyFarm) ? tr(emptyFarm ? 'map.emptyFarm' : 'map.empty') : null;
  const surface = (
    <SurfaceBoundary
      fallback={
        <Suspense fallback={null}>
          <SchemeSurface {...surfaceProps()} />
        </Suspense>
      }
    >
      <Suspense fallback={null}>
        <NativeSurface ref={surfaceRef} {...surfaceProps()} />
      </Suspense>
    </SurfaceBoundary>
  );
  function surfaceProps() {
    return {
      animals: mapAnimals,
      fences: mapFences,
      selectedId,
      insets,
      scopeKey,
      placing: placeMode && selectedPlaceable ? selectedId : null,
      draggableIds,
      fixedView: pilot,
      onSelectAnimal,
      onPlace: place,
      onBaseState: setBaseState,
      onUsable: setUsable,
      onCapabilities: setCaps,
      onSkipped,
      labels: surfaceLabels,
      onSelectFence: openPen,
    };
  }

  const selConf = selected ? mapAnimals.find((a) => a.id === selected.id)?.confidence : undefined;
  const selMotion = useMotion(selected && selected.lat != null && selected.lng != null ? selected.id : null, selected?.lastSeenAt);
  const confidenceNote = selected ? (selected.lat == null || selected.lng == null ? 'map.sel.noPosition' : selConf === 'stale' ? 'map.sel.stale' : selConf === 'unconfirmed' ? 'map.sel.unconfirmed' : null) : null;
  const statusInk = (s: string) => (s === 'danger' ? colors.danger : s === 'warning' ? colors.warning : colors.ink2);

  // ---- the summary: the row "outside the pen" (only when there is trouble) and one quiet line --------------------------------------
  const known = kind === 'known' || kind === 'outdated';
  const openHerd = () => navigation.navigate('Herd', { filter: 'danger', stamp: Date.now() });
  const outNames = nameList(out.map((a) => demoName(a.name, a.isDemo)));
  const outSub = out.length === 1 ? `${outNames.shown[0]} · ${ago(out[0].lastSeenAt)}` : `${outNames.shown.join(', ')}${outNames.more ? ` ${tr('map.more', { n: outNames.more })}` : ''}`;
  // the sheet (audit 3, item 2): the animal outside the pen, the collars without connection, the pens with the delivery of the border; the numbers of
  // the old quiet line live in the Herd (it said the same things a second time)
  const outTitle = out.length === 1 ? tr('map.out.one', { name: demoName(out[0].name, out[0].isDemo) }) : tr('map.out.many', { n: out.length });
  const lostList = known ? list.filter((a) => a.status === 'offline' || positionConfidence(a, now) === 'stale') : [];
  const lostTitle = lostList.length === 1 ? tr('map.lost.one', { name: demoName(lostList[0].name, lostList[0].isDemo), ago: ago(lostList[0].lastSeenAt) }) : tr('map.lost.many', { n: lostList.length });
  const problemRow =
    known && out.length > 0 ? (
      <Touch
        testID="map-out-row"
        radius={0}
        onPress={openHerd}
        accessibilityRole="button"
        accessibilityLabel={`${outTitle}. ${out.length === 1 && outsideOf(out[0]) ? outsideLine(tr, outsideOf(out[0])!, ago(out[0].lastSeenAt)) : outSub}`}
        style={{ minHeight: 72, flexDirection: 'row', alignItems: 'center', columnGap: 16, paddingVertical: 12, paddingHorizontal: margin }}
      >
        <StatusMark status="danger" />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={[typography.bodyL, { fontWeight: '500', color: colors.danger }]}>{outTitle}</Text>
          <Text testID="map-out-sub" style={[typography.bodySm, { color: colors.ink2 }]}>{out.length === 1 ? (outsideOf(out[0]) ? outsideLine(tr, outsideOf(out[0])!, ago(out[0].lastSeenAt)) : ago(out[0].lastSeenAt)) : outSub}</Text>
        </View>
        {out.length > 1 ? <Text style={[typography.title1, { fontWeight: '500', color: colors.danger }]}>{out.length}</Text> : null}
        <CaretRight size={20} color={colors.ink2} weight="regular" />
      </Touch>
    ) : null;
  const lostRow =
    lostList.length > 0 ? (
      <Touch
        testID="map-lost-row"
        radius={0}
        onPress={() => navigation.navigate('Herd', { filter: 'offline', stamp: Date.now() })}
        accessibilityRole="button"
        accessibilityLabel={lostTitle}
        style={{ minHeight: 56, flexDirection: 'row', alignItems: 'center', columnGap: 16, paddingVertical: 8, paddingHorizontal: margin }}
      >
        <StatusMark status="offline" />
        <Text style={[typography.bodyL, { flex: 1, minWidth: 0 }]}>{lostTitle}</Text>
        <CaretRight size={20} color={colors.ink2} weight="regular" />
      </Touch>
    ) : null;

  const motionText = motionLine(tr, selMotion);
  const selOutside = selected ? outsideOf(selected) : null;
  const selectedBlock = selected ? (
    <View testID="map-selected" style={{ paddingHorizontal: margin, paddingBottom: 16, rowGap: 16 }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', columnGap: 16 }}>
        <View style={{ paddingTop: 4 }}>
          <StatusMark status={selected.status} />
        </View>
        <View style={{ flex: 1, minWidth: 0, paddingTop: 0 }}>
          <Text style={[typography.bodyL, { fontWeight: '500' }]}>{demoName(selected.name, selected.isDemo)}</Text>
          <Text style={[typography.bodySm, { color: colors.ink2 }]}>{`${statusLabel(tr, selected.status)} · ${tr('map.sel.seen', { ago: ago(selected.lastSeenAt) })}`}</Text>
          {selOutside ? <Text testID="map-selected-outside" style={[typography.bodySm, { color: colors.ink2 }]}>{outsideLine(tr, selOutside)}</Text> : null}
          {confidenceNote ? <Text accessibilityLiveRegion="polite" style={[typography.bodySm, { color: colors.ink }]}>{tr(confidenceNote)}</Text> : null}
          {motionText && !confidenceNote ? <Text testID="map-selected-motion" accessibilityLabel={`${motionText}. ${tr('motion.a11y')}`} style={[typography.bodySm, { color: colors.ink2 }]}>{motionText}</Text> : null}
        </View>
        <IconButton testID="map-selected-clear" icon={X} label={tr('map.sel.close')} onPress={clearSelection} color={colors.ink} style={{ marginTop: -8, marginRight: -8 }} />
      </View>
      <View style={{ rowGap: 8 }}>
        <Button testID="map-selected-profile" block label={tr('common.profile')} onPress={() => navigation.navigate('Profile', { animalId: selected.id })} />
        {selectedPlaceable && caps.tiles ? (
          <Button testID="map-place-here" block variant="tonal" label={tr(placeMode ? 'map.sel.hereOff' : 'map.sel.hereOn')} onPress={() => setPlaceMode((m) => !m)} />
        ) : null}
      </View>
    </View>
  ) : null;

  // problem animals as rows (the expanded sheet): a tap shows the animal on the map
  const troubleRows = sheet === 'expanded' && !selected ? sortHerd(list.filter((a) => a.status !== 'ok')) : [];

  const notices = (
    <>
      <SnapshotNotice snapshots={[animals.snapshot, pens.snapshot, gateways.snapshot]} saveFailed={animals.snapshotSaveFailed || pens.snapshotSaveFailed || gateways.snapshotSaveFailed} />
      {!animals.loading && !animals.error && <PositionsBanner animals={list} gateways={gateways.data ?? null} gatewaysFailed={!!gateways.error} withOutside={false} compact={wide || sheet !== 'expanded'} />}
    </>
  );

  const body = (
    <>
      {selectedBlock}
      {!selected ? (
        <>
          {emptyText && !emptyFarm ? <Text accessibilityLiveRegion="polite" style={[typography.body, { paddingHorizontal: margin, paddingTop: 8, paddingBottom: 16 }]}>{emptyText}</Text> : null}
          {/* a new farm: nothing to read yet, so the sheet leads to the first step. A collar comes first: without one there is no data at all (an animal and a pen follow) */}
          {emptyText && emptyFarm ? (
            <View style={{ paddingHorizontal: margin, paddingTop: 8, paddingBottom: 8, rowGap: 12 }}>
              <Text accessibilityLiveRegion="polite" style={[typography.bodyL, { fontWeight: '500' }]}>{emptyText}</Text>
              {isOwner ? <Button testID="map-empty-collar" block label={tr('collars.addSubmit')} onPress={() => navigation.navigate('Collars', { add: Date.now() })} /> : null}
              {canEditBoundaries ? (
                <View style={{ alignItems: 'flex-start', marginLeft: -12 }}>
                  <Button testID="map-empty-draw" variant="text" label={tr('map.empty.draw')} onPress={() => navigation.navigate('FenceEditor', { penId: null })} />
                </View>
              ) : null}
            </View>
          ) : null}
          {problemRow}
          {!emptyText ? lostRow : null}
          {cNote ? <Text accessibilityLiveRegion="polite" style={[typography.bodySm, { color: colors.ink2, paddingHorizontal: margin, paddingVertical: 8 }]}>{tr(cNote)}</Text> : null}
        </>
      ) : null}
      {!selected && pens.data && pens.data.length > 0 ? (
        <Touch
          testID="map-pens-row"
          radius={0}
          onPress={() => navigation.navigate('Pens')}
          accessibilityRole="button"
          accessibilityLabel={`${tr('pens.sheetRow.a11y', { n: pens.data.length })}${deviating && deviating.total > 0 ? `. ${tr('pens.sheetDelivery', { n: deviating.confirmed, m: deviating.total })}` : ''}`}
          style={{ minHeight: 56, flexDirection: 'row', alignItems: 'center', columnGap: 16, paddingVertical: 8, paddingHorizontal: margin }}
        >
          <Polygon size={24} color={colors.ink} weight="regular" />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={typography.bodyL}>{`${tr('pens.sheetRow')} · ${pens.data.length}`}</Text>
            {deviating && deviating.total > 0 ? <Text style={[typography.bodySm, { color: colors.ink2 }]}>{tr('pens.sheetDelivery', { n: deviating.confirmed, m: deviating.total })}</Text> : null}
          </View>
          <CaretRight size={20} color={colors.ink2} weight="regular" />
        </Touch>
      ) : null}
      {/* no pen yet, but animals: the row that opened the (empty) list of pens becomes the first step itself */}
      {!selected && pens.data && pens.data.length === 0 && !emptyFarm && canEditBoundaries ? (
        <Touch
          testID="map-draw-row"
          radius={0}
          onPress={() => navigation.navigate('FenceEditor', { penId: null })}
          accessibilityRole="button"
          style={{ minHeight: 56, flexDirection: 'row', alignItems: 'center', columnGap: 16, paddingVertical: 8, paddingHorizontal: margin }}
        >
          <Polygon size={24} color={colors.ink} weight="regular" />
          <Text style={[typography.bodyL, { flex: 1, minWidth: 0 }]}>{tr('map.empty.draw')}</Text>
          <CaretRight size={20} color={colors.ink2} weight="regular" />
        </Touch>
      ) : null}
      {notices}
      {skipped.animals + skipped.fences > 0 ? <Text style={[typography.bodySm, { color: colors.ink2, paddingHorizontal: margin, paddingVertical: 8 }]}>{tr('map.skipped', { n: skipped.animals + skipped.fences })}</Text> : null}
      {troubleRows.length > 0 ? (
        <View>
          <Text accessibilityRole="header" style={[typography.title2, { paddingHorizontal: margin, paddingTop: 16, paddingBottom: 4 }]}>{tr('map.sheet.problems')}</Text>
          {troubleRows.map((a, i) => (
            <View key={a.id}>
              {i > 0 ? <Divider inset={margin + 40} /> : null}
              <ListRow
                margin={margin}
                leading={<StatusMark status={a.status} />}
                trailing={<Text style={[typography.caption, typography.tabular, { fontWeight: '400', color: colors.ink2 }]}>{ago(a.lastSeenAt)}</Text>}
                accessibilityLabel={[demoName(a.name, a.isDemo), statusLabel(tr, a.status), ago(a.lastSeenAt)].join(', ')}
                onPress={() => {
                  onSelectAnimal(a.id);
                  setSheetRaw('peek');
                }}
              >
                <Text style={[typography.bodyL, { fontWeight: '500' }]}>{demoName(a.name, a.isDemo)}</Text>
                <Text style={[typography.bodySm, { fontWeight: '500', color: statusInk(a.status) }]}>{statusLabel(tr, a.status)}</Text>
              </ListRow>
            </View>
          ))}
        </View>
      ) : null}
      {pilot ? (
        <View style={{ paddingHorizontal: margin, paddingVertical: 8, rowGap: 8 }}>
          {unplaced.length > 0 ? (
            <>
              <Text style={[typography.bodySm, { color: colors.ink2 }]}>{tr('map.unplaced')}</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 0 }} contentContainerStyle={{ columnGap: 8, paddingVertical: 4, minHeight: 40 }}>
                {unplaced.map((a) => (
                  <Chip key={a.id} selected={a.id === selectedId} label={a.name} onPress={() => (a.id === selectedId ? clearSelection() : onSelectAnimal(a.id))} />
                ))}
              </ScrollView>
            </>
          ) : null}
          {note ? <Text style={[typography.bodySm, { color: note.error ? colors.danger : colors.ok }]}>{note.sent ? tr('sim.sent', { details: responseDetails(tr, note.sent) }) : note.text ? txt(note.text) : ''}</Text> : null}
        </View>
      ) : null}
      {freshText && !selected ? <FreshLine testID="map-fresh" live={fresh.kind === 'live'} text={freshText} paddingLeft={margin} paddingRight={margin} /> : null}
    </>
  );

  // ---- parts ---------------------------------------------------------------------------------------------------------------------
  const farmPanel = (
    <View
      testID="map-farm"
      style={{ minHeight: 56, flexDirection: 'row', alignItems: 'center', borderRadius: radius.btn, backgroundColor: colors.surface0, boxShadow: elevation.e2 }}
    >
      <Touch
        radius={radius.btn}
        disabled={memberships.length < 2}
        onPress={changeFarm}
        accessibilityRole={memberships.length < 2 ? undefined : 'button'}
        accessibilityLabel={memberships.length < 2 ? farmLabel : tr('map.farmButton', { name: farmLabel })}
        style={{ flex: 1, minWidth: 0, minHeight: 56, flexDirection: 'row', alignItems: 'center', columnGap: 8, paddingLeft: 20, paddingRight: wide ? 16 : 8 }}
      >
        <Text numberOfLines={1} style={[typography.title2, { flexShrink: 1, paddingVertical: 8 }]}>{farmLabel}</Text>
        {/* a chevron only where the farm can be changed (the account has more than one): the panel is a title, not a search field */}
        {memberships.length > 1 ? <CaretDown size={24} color={colors.ink2} weight="regular" /> : null}
      </Touch>
      {/* with the rail, Settings is its bottom cell: one entry, not two */}
      {!wide ? <View importantForAccessibility="no" style={{ width: 1, height: 32, backgroundColor: colors.borderSubtle }} /> : null}
      {!wide ? <IconButton testID="map-settings" icon={GearSix} label={tr('settings.title')} onPress={() => navigation.navigate('Settings')} color={colors.ink2} style={{ marginRight: 4 }} /> : null}
    </View>
  );

  const baseNotice =
    baseState === 'unavailable' && caps.tiles ? (
      <Banner floating icon={CloudSlash} text={tr('map.base.unavailable')} shortText={tr('map.base.unavailable.short')} actionLabel={tr('common.retry')} onAction={() => surfaceRef.current?.retryBase()} actionTestID="map-base-retry" alert />
    ) : null;
  const lostBanner =
    fresh.kind === 'lost' ? (
      <Banner floating icon={CloudSlash} testID="map-lost" text={tr('fresh.lostBanner')} actionLabel={tr('common.retry')} onAction={reloadAll} actionTestID="map-lost-retry" alert />
    ) : null;
  const pilotHint = pilot ? (
    !usable ? (
      <Text accessibilityLiveRegion="polite" style={[typography.bodySm, { color: colors.ink, backgroundColor: colors.surface0, borderRadius: radius.md, padding: 12, boxShadow: elevation.e1 }]}>{tr('map.tooSmall')}</Text>
    ) : (
      <Text style={[typography.bodySm, { color: colors.ink, backgroundColor: colors.surface0, borderRadius: radius.md, padding: 12, boxShadow: elevation.e1 }]}>
        {selected
          ? placeMode && caps.tiles
            ? tr('map.hint.placeNative', { name: selected.name })
            : tr(caps.tiles ? 'map.hint.selectedNative' : 'map.hint.selected', { name: selected.name })
          : tr('map.hint.drag')}
      </Text>
    )
  ) : null;

  // one column on the right: the zoom plaque (two zones 56 x 48 in one white plate, radius 16), below it "show the herd" 56 x 56, a 16 gap
  // with the sheet expanded the column must not climb under the farm bar or the status bar: bottom = min(sheetH + 16, windowH - 96 - columnH);
  // when even that does not fit, the zoom plate goes (the pinch zoom stays) and "show the herd" stays above the sheet
  const ZOOM_PLATE_H = 113;
  const fullColH = ZOOM_PLATE_H + 12 + 56;
  const sheetBottom = sheetH + 16;
  // the room above the sheet ends under the farm bar and the notices below it (topCover); the window height stands in until the box is measured
  const roomH = (areaH || layout.h) - topCover - 8;
  const zoomFits = wide || sheetBottom <= roomH - fullColH;
  const colH = zoomFits ? fullColH : 56;
  const ctlBottom = wide ? 24 : Math.max(16, Math.min(sheetBottom, roomH - colH));
  const controls = caps.zoom ? (
    <View pointerEvents="box-none" style={{ position: 'absolute', right: margin, bottom: ctlBottom, rowGap: 12, alignItems: 'flex-end', zIndex: 5 }}>
      {zoomFits ? <View style={{ width: 56, borderRadius: radius.lg, backgroundColor: colors.surface0, boxShadow: elevation.e2 }}>
        <View style={{ borderRadius: radius.lg, overflow: 'hidden' }}>
          <Touch testID="map-zoom-in" onPress={() => surfaceRef.current?.zoomBy(1)} accessibilityRole="button" accessibilityLabel={tr('map.ctl.zoomIn')} style={{ width: 56, height: 56, alignItems: 'center', justifyContent: 'center' }}>
            <Plus size={24} color={colors.ink} weight="regular" />
          </Touch>
          <View importantForAccessibility="no" style={{ height: 1, backgroundColor: colors.borderSubtle }} />
          <Touch testID="map-zoom-out" onPress={() => surfaceRef.current?.zoomBy(-1)} accessibilityRole="button" accessibilityLabel={tr('map.ctl.zoomOut')} style={{ width: 56, height: 56, alignItems: 'center', justifyContent: 'center' }}>
            <Minus size={24} color={colors.ink} weight="regular" />
          </Touch>
        </View>
      </View> : null}
      <Touch
        testID="map-recenter"
        radius={radius.lg}
        onPress={() => surfaceRef.current?.showHerd()}
        accessibilityRole="button"
        accessibilityLabel={tr('map.ctl.showHerd')}
        style={{ width: 56, height: 56, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface0, boxShadow: elevation.e2 }}
      >
        <CornersOut size={24} color={colors.ink} weight="regular" />
      </Touch>
    </View>
  ) : null;

  const collapsedText = selected
    ? `${demoName(selected.name, selected.isDemo)} · ${statusLabel(tr, selected.status)}`
    : known && out.length > 0 ? outTitle : cNote ? tr(cNote) : tr('map.sheet.title');

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface0 }} onLayout={(e: LayoutChangeEvent) => setAreaH(Math.round(e.nativeEvent.layout.height))}>
      <View testID="map-surface" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.mapLand }}>
        {surface}
        <StateBox
          loading={(animals.loading && !animals.data) || (pens.loading && !pens.data)}
          error={!animals.data || !pens.data ? animals.error || pens.error : null}
          onRetry={reloadAll}
        />
      </View>

      {/* the farm panel (and, in a wide window, the summary under it) */}
      <View pointerEvents="box-none" onLayout={(e: LayoutChangeEvent) => { if (!wide) setTopStackH(Math.round(e.nativeEvent.layout.height)); }} style={{ position: 'absolute', top: topPad, left: margin, ...(wide ? { width: PANEL_W } : { right: margin }), rowGap: 8, zIndex: 10 }}>
        {farmPanel}
        {lostBanner}
        {baseNotice}
        {pilotHint}
        {wide ? (
          <View testID="map-panel" style={{ borderRadius: radius.sheet, backgroundColor: colors.surface0, boxShadow: elevation.e2, maxHeight: Math.max(160, layout.h - topPad - 56 - 8 - 24) }}>
            <View style={{ borderRadius: radius.sheet, overflow: 'hidden', paddingVertical: 8, flexShrink: 1 }}>
              <ScrollView bounces={false} showsVerticalScrollIndicator={false}>{body}</ScrollView>
            </View>
          </View>
        ) : null}
      </View>

      {/* nothing of the map (a pen name, an animal name) is drawn under the status bar: a mask in the page colour */}
      {statusH > 0 ? <View pointerEvents="none" importantForAccessibility="no" style={{ position: 'absolute', top: 0, left: 0, right: 0, height: statusH, backgroundColor: colors.surface0, zIndex: 4 }} /> : null}

      {controls}

      {!wide ? (
        <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, bottom: 0 }}>
          <View
            testID="map-sheet"
            style={{ borderTopLeftRadius: radius.sheet, borderTopRightRadius: radius.sheet, backgroundColor: colors.surface0, boxShadow: elevation.sheet, maxHeight: sheet === 'peek' ? Math.min(Math.max(layout.sheet.peek, bodyH + 24), peekCap) : sheetMaxHeight(sheet, layout.h) }}
            onLayout={(e: LayoutChangeEvent) => setSheetH(e.nativeEvent.layout.height)}
          >
            <View style={{ borderTopLeftRadius: radius.sheet, borderTopRightRadius: radius.sheet, overflow: 'hidden', flexShrink: 1 }}>
              {/* the handle is decoration; the real control is this labelled button (24 dp, system.md 4.6) */}
              <Touch
                testID="map-sheet-toggle"
                accessibilityRole="button"
                accessibilityLabel={tr(sheet === 'expanded' ? 'map.sheet.collapse' : 'map.sheet.expand')}
                accessibilityState={{ expanded: sheet === 'expanded' }}
                {...({ 'aria-expanded': sheet === 'expanded' } as object)}
                onPress={() => setSheetRaw(nextSheetState(sheet, layout.lowHeight))}
                style={sheet === 'collapsed' ? { minHeight: layout.sheet.collapsedRow, flexDirection: 'row', alignItems: 'center', columnGap: 8, paddingHorizontal: 16 } : { height: 24, alignItems: 'center', justifyContent: 'center' }}
              >
                {sheet === 'collapsed' ? (
                  <>
                    <Text style={[typography.bodySm, { color: colors.ink, flex: 1 }]} numberOfLines={1}>{collapsedText}</Text>
                    <CaretUp size={20} color={colors.ink} weight="regular" />
                  </>
                ) : (
                  <View importantForAccessibility="no" accessibilityElementsHidden style={{ width: 32, height: 4, borderRadius: 2, backgroundColor: colors.handle }} />
                )}
              </Touch>
              {sheet !== 'collapsed' ? (
                <ScrollView bounces={false} showsVerticalScrollIndicator={sheet === 'expanded' || bodyH + 24 > peekCap} style={{ flexShrink: 1 }} contentContainerStyle={{ paddingBottom: 8 }} onContentSizeChange={(_w, h) => setBodyH(h)}>
                  {body}
                </ScrollView>
              ) : null}
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
};
