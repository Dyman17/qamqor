import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, LayoutChangeEvent, ScrollView } from 'react-native';
import { Gear } from 'phosphor-react-native/lib/module/icons/Gear';
import { Plus } from 'phosphor-react-native/lib/module/icons/Plus';
import { Minus } from 'phosphor-react-native/lib/module/icons/Minus';
import { Crosshair } from 'phosphor-react-native/lib/module/icons/Crosshair';
import { useTheme, Theme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { api } from '../services/api';
import { errorTx } from '../services/errors';
import { useLoad } from '../state/useLoad';
import { useSession } from '../state/session';
import { StateBox, StatusMark, statusLabel } from '../components';
import type { Tx } from '../i18n/types';
import { tx } from '../i18n/translate';
import { responseDetails } from '../services/simText';
import { Animal, CollarResponseDto } from '../types';
import { PositionsBanner } from './PositionsBanner';
import { SnapshotNotice } from './SnapshotNotice';
import { useTopPad } from '../state/useTopPad';
import { columnStyle } from '../navigation/layout';
import { useLayout } from '../navigation/useLayout';
import { placeAllowed } from './placeGuard';
import { countKind, countNote, countText } from '../state/countState';
import { mapBack } from '../navigation/backLevels';
import { useHardwareBack } from '../state/useHardwareBack';
import { nextSheetState, normalizeSheet, sheetMaxHeight, type SheetState } from '../navigation/mapSheet';
import { CaretDown } from 'phosphor-react-native/lib/module/icons/CaretDown';
import { CaretUp } from 'phosphor-react-native/lib/module/icons/CaretUp';
import { toMapAnimals, toMapFences } from '../map/convert';
import { positionConfidence } from '../map/confidence';
import { isLngLat } from '../map/geojson';
import type { BaseMapState, MapSurfaceHandle } from '../map/types';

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

export const MapScreen: React.FC<{ navigation: any }> = ({ navigation }) => {
  const t = useTheme();
  const { t: tr, tx: txt, fmt } = useI18n();
  const { colors, typography, fs, spacing } = t;
  const styles = useMemo(() => createStyles(t), [t]);
  const topPad = useTopPad();
  const { farm, farmId, memberships, changeFarm, dataMode, isOwner, user } = useSession();
  const animals = useLoad(() => api.getAnimals(), navigation, undefined, { snapshot: 'animals' });
  const pens = useLoad(() => api.getGeofences(), navigation, undefined, { snapshot: 'geofences' });
  // a failed read is NOT "no bases": getGateways itself answers null for an old server without the route
  const gateways = useLoad(() => api.getGateways(), navigation, undefined, { snapshot: 'gateways' });
  const layout = useLayout();
  const rail = layout.navKind === 'rail';
  const [sheetH, setSheetH] = useState(0);
  const [boxH, setBoxH] = useState(0);
  const [sheetRaw, setSheetRaw] = useState<SheetState>('peek');
  const sheet = normalizeSheet(sheetRaw, layout.lowHeight);
  // the map fills the whole area and the sheet lies over it: the camera keeps the herd out of what the top bar and the sheet cover
  const insetTop = topPad + t.sizes.fab + spacing.sm;
  const insets = useMemo(() => ({ top: insetTop, right: 0, bottom: sheetH, left: 0 }), [insetTop, sheetH]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [placeMode, setPlaceMode] = useState(false);
  const [note, setNote] = useState<{ text?: Tx; sent?: Pick<CollarResponseDto, 'zone' | 'sound' | 'vibrate'>; error?: boolean } | null>(null);
  const surfaceRef = useRef<MapSurfaceHandle>(null);
  const [baseState, setBaseState] = useState<BaseMapState>('loading');
  const [caps, setCaps] = useState({ zoom: false, tiles: false });
  const [usable, setUsable] = useState(true);
  const [skipped, setSkipped] = useState({ animals: 0, fences: 0 });
  const onSkipped = useCallback((n: { animals: number; fences: number }) => setSkipped((p) => (p.animals === n.animals && p.fences === n.fences ? p : n)), []);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), NOW_TICK_MS);
    return () => clearInterval(id);
  }, []);

  const list = useMemo(() => animals.data ?? [], [animals.data]);
  // unknown is not zero: a dash until a successful response, "outdated" after a failed refresh
  const kind = countKind(animals);
  const cNote = countNote(kind);
  const cnt = (n: number) => countText(kind, n);
  const counts = {
    danger: list.filter((a) => a.status === 'danger').length,
    noPen: list.filter((a) => !a.penId).length,
    // "no connection" = the server says offline OR the collar has gone quiet beyond its window: the pill and the sheet say the same thing
    offline: list.filter((a) => a.status === 'offline' || positionConfidence(a, now) === 'stale').length,
  };
  const online = list.length - counts.offline;
  const pillText = kind === 'loading' || kind === 'unavailable' ? '—' : `${online}/${list.length}`;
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
  const draggableIds = useMemo(() => (pilot ? new Set(list.filter((a) => a.isDemo).map((a) => a.id)) : NO_IDS), [pilot, list]);
  const scopeKey = `${user?.id ?? ''}:${farmId ?? ''}`;
  const surfaceLabels = useMemo(() => ({ zoomIn: tr('map.ctl.zoomIn'), zoomOut: tr('map.ctl.zoomOut'), showHerd: tr('map.ctl.showHerd'), surface: tr('nav.map') }), [tr]);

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

  const farmLabel = farm?.farmName ?? tr('map.farmDefault');
  const empty = !!pens.data && !!animals.data && mapFences.every((f) => f.ring.length === 0) && mapAnimals.every((a) => a.lat == null || a.lng == null);
  // nothing at all on the farm: said plainly, not as "no data"
  const emptyFarm = !!pens.data && !!animals.data && pens.data.length === 0 && animals.data.length === 0;
  const controlsBottom = sheetH + spacing.sm + t.sizes.touch + spacing.sm; // above the map's attribution button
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
    };
  }

  const ctl = (testID: string, label: string, onPress: () => void, icon: React.ReactNode) => (
    <TouchableOpacity testID={testID} style={styles.ctl} onPress={onPress} accessibilityRole="button" accessibilityLabel={label}>
      {icon}
    </TouchableOpacity>
  );
  const confidenceNote = selected ? (selected.lat == null || selected.lng == null ? 'map.sel.noPosition' : mapAnimals.find((a) => a.id === selected.id)?.confidence === 'stale' ? 'map.sel.stale' : mapAnimals.find((a) => a.id === selected.id)?.confidence === 'unconfirmed' ? 'map.sel.unconfirmed' : null) : null;
  const statusColor = (s: string) => (s === 'danger' ? colors.signalMap : s === 'offline' ? colors.offline : s === 'warning' ? colors.warning : colors.okDot);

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
          {/* green only for a count that is known and fresh: a dash or an outdated count gets a hollow dot, and outdated also says so in words */}
          <View style={kind === 'known' ? styles.sdot : styles.sdotHollow} />
          <Text style={styles.connText} accessibilityLabel={cNote ? `${pillText}, ${tr(cNote)}` : undefined}>{pillText}{kind === 'outdated' ? ` · ${tr('map.pill.stale')}` : ''}</Text>
        </TouchableOpacity>
        {/* with the rail, Settings is its bottom cell: one entry, not two */}
        {!rail && (
          <TouchableOpacity style={styles.gearButton} accessibilityLabel={tr('settings.title')} onPress={() => navigation.navigate('Settings')}>
            <Gear color={colors.ink} size={fs(20)} weight="regular" />
          </TouchableOpacity>
        )}
      </View>

      <View testID="map-surface" style={styles.mapCanvas} onLayout={(e: LayoutChangeEvent) => setBoxH(e.nativeEvent.layout.height)}>
        {surface}

        <StateBox
          loading={(animals.loading && !animals.data) || (pens.loading && !pens.data)}
          error={animals.error || pens.error}
          onRetry={() => { animals.reload(); pens.reload(); }}
        />
        {!animals.loading && !animals.error && !pens.error && empty && (!pilot || emptyFarm) && (
          <View accessibilityLiveRegion="polite" style={[styles.emptyNote, { top: insetTop + spacing.lg }]}>
            <Text style={[typography.caption, { color: colors.ink, textAlign: 'center' }]}>{tr(emptyFarm ? 'map.emptyFarm' : 'map.empty')}</Text>
          </View>
        )}
        {pilot && !usable && (
          <Text accessibilityLiveRegion="polite" style={[typography.caption, styles.hint, { bottom: sheetH + spacing.sm }]}>{tr('map.tooSmall')}</Text>
        )}
        {pilot && usable && (
          <Text style={[typography.caption, styles.hint, { bottom: sheetH + spacing.sm }]}>
            {selected
              ? placeMode && caps.tiles
                ? tr('map.hint.placeNative', { name: selected.name })
                : tr(caps.tiles ? 'map.hint.selectedNative' : 'map.hint.selected', { name: selected.name })
              : tr('map.hint.drag')}
          </Text>
        )}

        {/* the map background is the provider's; the animals and fences are ours and stay on the screen without it */}
        {baseState === 'unavailable' && caps.tiles && (
          <View accessibilityLiveRegion="polite" style={[styles.notice, { top: insetTop }]}>
            <Text style={[typography.caption, { color: colors.ink, flex: 1 }]}>{tr('map.base.unavailable')}</Text>
            <TouchableOpacity testID="map-base-retry" style={styles.btnSmall} onPress={() => surfaceRef.current?.retryBase()} accessibilityRole="button">
              <Text style={styles.btnSmallText}>{tr('common.retry')}</Text>
            </TouchableOpacity>
          </View>
        )}

        {caps.zoom && (
          <View pointerEvents="box-none" style={[styles.controls, { bottom: controlsBottom }]}>
            {ctl('map-zoom-in', tr('map.ctl.zoomIn'), () => surfaceRef.current?.zoomBy(1), <Plus color={colors.ink} size={fs(22)} />)}
            {ctl('map-zoom-out', tr('map.ctl.zoomOut'), () => surfaceRef.current?.zoomBy(-1), <Minus color={colors.ink} size={fs(22)} />)}
            {ctl('map-recenter', tr('map.ctl.showHerd'), () => surfaceRef.current?.showHerd(), <Crosshair color={colors.ink} size={fs(22)} />)}
          </View>
        )}
      </View>

      <View pointerEvents="box-none" style={styles.sheetDock}>
      <View style={[styles.sheet, { maxHeight: sheetMaxHeight(sheet, layout.h) }]} onLayout={(e) => setSheetH(e.nativeEvent.layout.height)}>
      {/* the handle is decoration; the real control is this labelled button */}
      <TouchableOpacity
        testID="map-sheet-toggle"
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
            {sheet === 'collapsed' && selected ? `${demoName(selected.name, selected.isDemo)} · ${statusLabel(tr, selected.status)}` : sheet === 'collapsed' ? `${cnt(counts.danger)} ${tr('map.tile.out')} · ${cnt(counts.noPen)} ${tr('map.tile.noPen')} · ${cnt(counts.offline)} ${tr('map.tile.offline')}${kind === 'outdated' ? ` · ${tr('count.outdated')}` : ''}` : tr('map.sheet.title')}
          </Text>
          {sheet === 'expanded' ? <CaretDown color={colors.ink} size={fs(20)} /> : <CaretUp color={colors.ink} size={fs(20)} />}
        </View>
      </TouchableOpacity>
      {sheet !== 'collapsed' && (
      <ScrollView bounces={false} showsVerticalScrollIndicator={sheet === 'expanded'} contentContainerStyle={styles.sheetContent}>
        {selected && (
          <View testID="map-selected" style={styles.selBlock}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
              <StatusMark status={selected.status} color={statusColor(selected.status)} size={fs(18)} />
              <Text style={[typography.bodyL, { color: colors.ink, flex: 1 }]}>{demoName(selected.name, selected.isDemo)}</Text>
            </View>
            <Text style={[typography.caption, { color: colors.ink2 }]}>{statusLabel(tr, selected.status)}</Text>
            <Text style={[typography.caption, { color: colors.ink2 }]}>{tr('map.sel.seen', { ago: fmt.ago(selected.lastSeenAt) })}</Text>
            {confidenceNote && <Text accessibilityLiveRegion="polite" style={[typography.caption, { color: colors.ink }]}>{tr(confidenceNote)}</Text>}
            <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' }}>
              <TouchableOpacity testID="map-selected-profile" style={styles.btnSmall} onPress={() => navigation.navigate('Profile', { animalId: selected.id })} accessibilityRole="button">
                <Text style={styles.btnSmallText}>{tr('common.profile')}</Text>
              </TouchableOpacity>
              {selectedPlaceable && caps.tiles && (
                <TouchableOpacity testID="map-place-here" style={[styles.btnSmall, styles.btnSmallSecondary]} onPress={() => setPlaceMode((m) => !m)} accessibilityRole="button" accessibilityState={{ selected: placeMode }}>
                  <Text style={[styles.btnSmallText, { color: colors.ink }]}>{tr(placeMode ? 'map.sel.hereOff' : 'map.sel.hereOn')}</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity testID="map-selected-clear" style={[styles.btnSmall, styles.btnSmallSecondary]} onPress={clearSelection} accessibilityRole="button">
                <Text style={[styles.btnSmallText, { color: colors.ink }]}>{tr('map.sel.close')}</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}
        <SnapshotNotice snapshots={[animals.snapshot, pens.snapshot, gateways.snapshot]} saveFailed={animals.snapshotSaveFailed || pens.snapshotSaveFailed || gateways.snapshotSaveFailed} />
        {!animals.loading && !animals.error && <PositionsBanner animals={list} gateways={gateways.data ?? null} gatewaysFailed={!!gateways.error} />}
        {skipped.animals + skipped.fences > 0 && (
          <Text style={[typography.caption, { color: colors.ink2 }]}>{tr('map.skipped', { n: skipped.animals + skipped.fences })}</Text>
        )}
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
                      onPress={() => (a.id === selectedId ? clearSelection() : onSelectAnimal(a.id))}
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
  sdotHollow: {
    width: sz(8),
    height: sz(8),
    borderRadius: sz(4),
    borderWidth: 2,
    borderColor: colors.ink3,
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
  controls: { position: 'absolute', right: spacing.lg, gap: spacing.sm, zIndex: 5 },
  ctl: { width: sizes.touch, height: sizes.touch, borderRadius: sizes.touch / 2, backgroundColor: colors.surfaceGlass, borderWidth: 1, borderColor: colors.borderSubtle, alignItems: 'center', justifyContent: 'center' },
  notice: { position: 'absolute', left: spacing.lg, right: spacing.lg + sizes.touch + spacing.sm, /* the zoom column keeps its place */ zIndex: 6, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, backgroundColor: colors.surfaceGlass, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderSubtle, padding: spacing.sm },
  selBlock: { gap: spacing.xs, backgroundColor: colors.surface2, borderRadius: radius.md, padding: spacing.md, borderWidth: 1, borderColor: colors.borderSubtle },
  // a surface of its own: the text lies over a map with streets, so it needs the same glass as the notice
  emptyNote: { position: 'absolute', alignSelf: 'center', maxWidth: '86%', backgroundColor: colors.surfaceGlass, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderSubtle, paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  hint: { position: 'absolute', bottom: spacing.sm, left: spacing.lg, right: spacing.lg, color: colors.mapLine, textAlign: 'center' },
  chip: { minHeight: sizes.touch, minWidth: sizes.touch, justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: radius.pill, backgroundColor: colors.surface2 },
  chipActive: { backgroundColor: colors.primary },
  chipText: { ...typography.caption, color: colors.ink },
  chipTextActive: { color: colors.onPrimary, fontWeight: '700' },
  btnSmall: { minHeight: sizes.btnCompact, minWidth: sizes.touch, paddingHorizontal: spacing.md, backgroundColor: colors.primary, borderRadius: radius.sm, justifyContent: 'center' },
  btnSmallSecondary: { backgroundColor: colors.surface2, borderWidth: 1, borderColor: colors.borderSubtle },
  btnSmallText: { ...typography.caption, color: colors.onPrimary, fontWeight: '600' },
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

