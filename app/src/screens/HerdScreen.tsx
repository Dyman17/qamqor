import React, { useState, useEffect, useRef } from 'react';
import { View, Text, FlatList, ScrollView } from 'react-native';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { api } from '../services/api';
import { useLoad } from '../state/useLoad';
import { usePolling } from '../state/usePolling';
import { useSession } from '../state/session';
import { Plus } from 'phosphor-react-native/lib/module/icons/Plus';
import { X } from 'phosphor-react-native/lib/module/icons/X';
import { Cow } from 'phosphor-react-native/lib/module/icons/Cow';
import { MagnifyingGlass } from 'phosphor-react-native/lib/module/icons/MagnifyingGlass';
import { ArrowsLeftRight } from 'phosphor-react-native/lib/module/icons/ArrowsLeftRight';
import { toggleId, pruneSelection } from './steerLogic';
import { StateBox, statusLabel, DemoBadge, StatusMark } from '../components';
import { AnimalStatus } from '../types';
import { getHerdEmptyState } from './herdEmptyState';
import { PositionsBanner } from './PositionsBanner';
import { SnapshotNotice } from './SnapshotNotice';
import { useTopPad } from '../state/useTopPad';
import { columnStyle } from '../navigation/layout';
import { countKind, countNote, countText } from '../state/countState';
import { herdBack } from '../navigation/backLevels';
import { ListDetail } from '../navigation/ListDetail';
import { useLayout } from '../navigation/useLayout';
import { useHerdSelection } from '../state/herdSelection';
import { animalGone, detailKind, leavingTwoPane, paneAnimalId, rowTap } from '../navigation/herdPane';
import { AnimalDetail } from './AnimalProfileScreen';
import { useHardwareBack } from '../state/useHardwareBack';
import { SettingsLink } from '../ui/SettingsLink';
import { Button, Chip, CheckboxMark, Divider, EmptyState, Fab, FreshStrip, ListRow, SearchField, TopBar, useMinuteNow } from '../ui';
import { combineMeta, freshWords, freshnessOf, relativeTimeAllowed } from '../state/freshness';
import { majorityPen, rowSubKind, showPen, visibleHerd } from './herdRows';
import { toMapFences } from '../map/convert';
import { positionConfidence } from '../map/confidence';
import { distanceLabel, outsideFrom, outsideReliable } from '../map/outside';

/** a 24 dp fade on the right edge of a horizontal row: strips of the page colour with growing opacity (no gradient dependency) */
const EdgeFade: React.FC = () => {
  const { colors } = useTheme();
  const alphas = ['00', '33', '66', '99', 'CC', 'F2'];
  return (
    <View pointerEvents="none" importantForAccessibility="no" style={{ position: 'absolute', top: 0, bottom: 0, right: 0, width: 24, flexDirection: 'row' }}>
      {alphas.map((a) => <View key={a} style={{ flex: 1, backgroundColor: `${colors.surface0}${a}` }} />)}
    </View>
  );
};

export const HerdScreen: React.FC<{ navigation: any; route?: any }> = ({ navigation, route }) => {
  const { colors, typography } = useTheme();
  const { t: tr, fmt } = useI18n();
  const topPad = useTopPad(0);
  const [filter, setFilter] = useState<'all' | AnimalStatus>('all');
  const [chipsEnd, setChipsEnd] = useState(false);
  const [chipsW, setChipsW] = useState(0);
  const [chipsBox, setChipsBox] = useState(0);
  const [search, setSearch] = useState('');
  // the map's "outside the pen" row opens the herd with this filter (`stamp` makes a second tap count again)
  const asked: string | undefined = route?.params?.filter;
  const askedAt = route?.params?.stamp;
  useEffect(() => {
    if (asked === 'danger' || asked === 'warning' || asked === 'offline' || asked === 'ok') {
      setFilter(asked);
      setSearch('');
    }
  }, [asked, askedAt]);
  const { canEditBoundaries, user, farmId } = useSession();
  const layout = useLayout();
  const two = layout.panes !== null;
  const sel = useHerdSelection();
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const animals = useLoad(() => api.getAnimals(), navigation, undefined, { snapshot: 'animals' });
  const pens = useLoad(() => api.getGeofences(), navigation, undefined, { snapshot: 'geofences' });
  // a failed read is NOT "no bases" (getGateways answers null itself for an old server)
  const gateways = useLoad(() => api.getGateways(), navigation, undefined, { snapshot: 'gateways' });
  usePolling(navigation, [animals.poll, pens.poll]);
  const minuteNow = useMinuteNow();
  const fences = React.useMemo(() => toMapFences(pens.data ?? [], (p) => p.name), [pens.data]);
  const fresh = freshnessOf(combineMeta([animals.meta, pens.meta]), minuteNow);
  const rel = relativeTimeAllowed(fresh);
  const freshText = freshWords(fresh, tr, fmt, 'strip');

  const penName = (id: string | null) => (id ? pens.data?.find((p) => p.id === id)?.name ?? tr('pen.default') : tr('pen.none'));
  const all = animals.data ?? [];
  // unknown is not zero: a dash until a successful response, "outdated" after a failed refresh
  const herdKind = countKind(animals);
  const herdNote = countNote(herdKind);
  const { searchMatches, shown: filtered } = visibleHerd(all, search, filter);
  const emptyState = animals.loading || animals.error
    ? null
    : getHerdEmptyState(all.length, searchMatches.length, filtered.length);

  // the pen is written in a row only when it differs from the pen most of the herd is in
  const commonPen = majorityPen(all);
  const picked = pruneSelection(selected, all);
  const stopSelecting = () => {
    setSelecting(false);
    setSelected([]);
  };
  useHardwareBack(navigation, () => {
    const d = herdBack(selecting, two && !!sel.id);
    if (d === 'leave') return false;
    if (d === 'stopSelecting') stopSelecting();
    else sel.close();
    return true;
  });

  // 840 -> 839 with an animal open: it becomes the stack screen (back returns here, to the list)
  const prevTwo = useRef(two);
  useEffect(() => {
    const was = prevTwo.current;
    prevTwo.current = two;
    if (leavingTwoPane(was, two, sel.id, navigation.isFocused?.() ?? true, selecting)) navigation.navigate('Profile', { animalId: sel.id, from: 'herd' });
  }, [two]);

  // the selected animal is no longer in the (successfully loaded) list: the detail closes with a message
  useEffect(() => {
    if (animalGone(sel.id, animals.data)) sel.markGone();
  }, [sel.id, animals.data]);
  // the herd selection (multi) belongs to this account + farm too
  useEffect(() => {
    setSelecting(false);
    setSelected([]);
  }, [user?.id, farmId]);
  const steer = () => {
    if (picked.length === 0) return;
    navigation.navigate('Steer', { animalIds: picked });
    stopSelecting();
  };

  const clearFilters = () => {
    setSearch('');
    setFilter('all');
  };

  // search and filters need data to work on: not while the first load runs or failed, not for an empty herd
  const hasData = !!animals.data && all.length > 0;
  const statusInk = (st: string) => (st === 'danger' ? colors.danger : st === 'warning' ? colors.warning : colors.offline);
  const statusOf = (st: string) => statusLabel(tr, st);
  // a failed first load: the title stays as it is, the banner under it tells the failure once
  const headerCount = herdKind === 'unavailable' ? null : `${countText(herdKind, all.length)}${herdNote ? ` · ${tr(herdNote)}` : ''}`;

  // two panes: the detail shows the chosen animal, or until one is chosen the first row (derived, see paneAnimalId)
  const shownId = paneAnimalId(two, selecting, sel.id, sel.gone, filtered[0]?.id ?? null);

  const list = (
    <View style={{ flex: 1, backgroundColor: colors.surface0, ...columnStyle('list'), paddingTop: topPad }}>
      {selecting ? (
        <TopBar title={tr('herd.selected', { n: picked.length })} onBack={stopSelecting} backIcon={X} backLabel={tr('common.cancel')} />
      ) : (
        <TopBar
          title={tr('herd.title')}
          count={headerCount}
          end={<View style={{ flexDirection: 'row', alignItems: 'center' }}>{canEditBoundaries && all.length > 0 ? <Button variant="text" label={tr('herd.select')} onPress={() => setSelecting(true)} /> : null}<SettingsLink navigation={navigation} /></View>}
        />
      )}

      {freshText ? <FreshStrip testID="herd-fresh" text={freshText} margin={16} onRetry={fresh.kind === 'lost' ? () => { animals.reload(); pens.reload(); } : undefined} retryLabel={tr('common.retry')} /> : null}
      <SnapshotNotice snapshots={[animals.snapshot, pens.snapshot, gateways.snapshot]} saveFailed={animals.snapshotSaveFailed || pens.snapshotSaveFailed || gateways.snapshotSaveFailed} />
      {!animals.loading && !animals.error && <PositionsBanner animals={all} gateways={gateways.data ?? null} gatewaysFailed={!!gateways.error} short />}

      {hasData && (
        <>
          <View style={{ paddingHorizontal: 16 }}>
            <SearchField
              placeholder={tr('herd.search.placeholder')}
              value={search}
              onChangeText={setSearch}
              accessibilityLabel={tr('herd.search.a11y')}
              returnKeyType="search"
              inputMode="search"
              autoCorrect={false}
              autoCapitalize="none"
              blurOnSubmit
            />
          </View>
          <View style={{ flexGrow: 0, flexShrink: 0 }}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ flexGrow: 0, flexShrink: 0 }}
              contentContainerStyle={{ columnGap: 8, paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8, minHeight: 56 }}
              scrollEventThrottle={32}
              onScroll={(e) => { const m = e.nativeEvent; setChipsEnd(m.contentOffset.x + m.layoutMeasurement.width >= m.contentSize.width - 4); }}
              onContentSizeChange={(w) => setChipsW(w)}
              onLayout={(e) => setChipsBox(e.nativeEvent.layout.width)}
            >
              {(['all', 'ok', 'danger', 'warning', 'offline'] as const).map((st) => (
                <Chip key={st} selected={filter === st} onPress={() => setFilter(st)} label={st === 'all' ? tr('herd.chip.all') : statusOf(st)} />
              ))}
            </ScrollView>
            {/* the right edge fades while more chips wait behind it: a chip is never cut without a sign that the row scrolls */}
            {chipsW > chipsBox && !chipsEnd ? <EdgeFade /> : null}
          </View>
        </>
      )}

      <StateBox
        loading={animals.loading && !animals.data}
        rows={6}
        error={animals.data ? null : animals.error}
        empty={emptyState ? tr(`herd.empty.${emptyState}` as const) : null}
        emptyIcon={emptyState === 'emptyHerd' ? Cow : emptyState ? MagnifyingGlass : undefined}
        emptyHint={emptyState === 'emptyHerd' ? tr('herd.empty.emptyHerdHint') : undefined}
        onRetry={animals.reload}
        emptyAction={
          emptyState === 'emptyHerd' ? (
            <Button label={tr('herd.empty.add')} icon={Plus} onPress={() => navigation.navigate('AddAnimal')} />
          ) : emptyState ? (
            <Button variant="tonal" size="sm" label={tr('herd.clearFilters')} onPress={clearFilters} />
          ) : undefined
        }
      />

      <FlatList
        keyboardShouldPersistTaps="handled"
        data={filtered}
        keyExtractor={(item) => item.id}
        refreshing={animals.loading && !!animals.data}
        onRefresh={animals.reload}
        extraData={rel}
        ItemSeparatorComponent={() => <Divider inset={56} />}
        contentContainerStyle={{ paddingBottom: selecting ? 0 : 96 }}
        renderItem={({ item }) => {
          const word = item.status === 'ok' ? null : statusOf(item.status);
          // outside the zone: how far from the pen (a trusted position and a pen to measure from), said once; the status word above already says "вне зоны"
          const outInfo = item.status === 'danger' && item.lat != null && item.lng != null && outsideReliable(positionConfidence(item, minuteNow))
            ? outsideFrom({ lat: item.lat, lng: item.lng }, item.penId ? fences.filter((f) => f.id === item.penId) : fences)
            : null;
          const kind = rowSubKind(item, showPen(item, all, commonPen), !!outInfo);
          const sub = kind === 'out' ? tr('herd.rowOut', { tag: item.tag, line: tr('outside.short', { dist: distanceLabel(outInfo!.distanceM, tr('map.far.m'), tr('map.far.km')) }) })
            : kind === 'pen' ? tr('herd.rowSub', { tag: item.tag, pen: penName(item.penId) }) : tr('herd.rowTag', { tag: item.tag });
          const ago = rel ? fmt.ago(item.lastSeenAt) : fmt.stamp(item.lastSeenAt);
          return (
            <ListRow
              selected={two && !selecting && shownId === item.id}
              leading={selecting ? <CheckboxMark checked={selected.includes(item.id)} /> : <StatusMark status={item.status} />}
              trailing={<Text style={[typography.caption, typography.tabular, { fontWeight: '400', color: colors.ink2 }]}>{ago}</Text>}
              accessibilityRole={selecting ? 'checkbox' : 'button'}
              accessibilityLabel={[item.name, statusOf(item.status), sub, ago].join(', ')}
              accessibilityState={selecting ? { checked: selected.includes(item.id) } : two ? { selected: shownId === item.id } : undefined}
              {...(two && !selecting ? { 'aria-selected': shownId === item.id } : {})}
              onPress={() => {
                const act = rowTap(two, selecting);
                if (act === 'toggle') setSelected((s) => toggleId(s, item.id));
                else if (act === 'select') sel.select(item.id);
                else navigation.navigate('Profile', { animalId: item.id, from: 'herd' });
              }}
              onLongPress={canEditBoundaries && !selecting ? () => { setSelecting(true); setSelected([item.id]); } : undefined}
            >
              <Text style={[typography.bodyL, { fontWeight: '500' }]}>{item.name}</Text>
              {word ? <Text style={[typography.bodySm, { fontWeight: '500', color: statusInk(item.status) }]}>{word}</Text> : null}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8 }}>
                {item.isDemo && <DemoBadge />}
                <Text style={[typography.bodySm, typography.tabular, { color: colors.ink2, flexShrink: 1 }]}>{sub}</Text>
              </View>
            </ListRow>
          );
        }}
      />
      {selecting && !two ? (
        <View style={{ paddingHorizontal: 16, paddingVertical: 12, backgroundColor: colors.surface0, borderTopWidth: 1, borderTopColor: colors.borderSubtle }}>
          <Button block label={tr('herd.steer')} icon={ArrowsLeftRight} disabled={picked.length === 0} onPress={steer} />
        </View>
      ) : null}
      {!selecting && all.length > 0 ? <Fab label={tr('herd.fab')} icon={Plus} onPress={() => navigation.navigate('AddAnimal')} style={{ position: 'absolute', right: 16, bottom: 16 }} /> : null}
    </View>
  );

  const kind = detailKind(selecting, shownId, sel.gone);
  const detail =
    kind === 'selection' ? (
      <View style={{ flex: 1, paddingTop: topPad, paddingHorizontal: 0 }}>
        <TopBar title={tr('herd.selected', { n: picked.length })} margin={24} />
        <View style={{ paddingHorizontal: 24, rowGap: 4, paddingBottom: 24 }}>
          {picked.map((id) => (
            <Text key={id} style={typography.body}>{all.find((a) => a.id === id)?.name ?? id}</Text>
          ))}
        </View>
        <View style={{ paddingHorizontal: 24, rowGap: 8 }}>
          <Button block label={tr('herd.steer')} icon={ArrowsLeftRight} disabled={picked.length === 0} onPress={steer} />
          <Button variant="tonal" label={tr('common.cancel')} onPress={stopSelecting} />
        </View>
      </View>
    ) : kind === 'animal' && shownId ? (
      <AnimalDetail key={`${user?.id ?? ''}|${farmId ?? ''}|${shownId}`} animalId={shownId} navigation={navigation} showBack={false} onChanged={() => void animals.reload()} focusHeading={!!sel.id && sel.focusId === sel.id} onFocused={sel.focusDone} />
    ) : (animals.loading && !animals.data) || (!!animals.data && all.length === 0) ? (
      // loading, or an empty herd (the list already says so with its own EmptyState): the right pane stays quiet
      <View style={{ flex: 1 }} />
    ) : (
      <View accessibilityLiveRegion="polite" style={{ flex: 1, justifyContent: 'center', paddingTop: topPad, paddingBottom: 48 }}>
        <EmptyState
          icon={Cow}
          margin={24}
          title={tr(kind === 'gone' ? 'herd.detail.goneTitle' : 'herd.detail.emptyTitle')}
          text={tr(kind === 'gone' ? 'herd.detail.gone' : 'herd.detail.empty')}
        />
      </View>
    );

  return <ListDetail panes={layout.panes} list={list} detail={detail} />;
};
