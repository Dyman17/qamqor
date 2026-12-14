import React, { useState, useMemo, useEffect, useRef } from 'react';
import { View, Text, StyleSheet, TextInput, FlatList, TouchableOpacity, ScrollView } from 'react-native';
import { useTheme, Theme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { api } from '../services/api';
import { useLoad } from '../state/useLoad';
import { useSession } from '../state/session';
import { CheckSquare } from 'phosphor-react-native/lib/module/icons/CheckSquare';
import { Square } from 'phosphor-react-native/lib/module/icons/Square';
import { toggleId, pruneSelection } from './steerLogic';
import { StateBox, statusLabel, DemoBadge, StatusMark } from '../components';
import { AnimalStatus } from '../types';
import { getHerdEmptyState } from './herdEmptyState';
import { PositionsBanner } from './PositionsBanner';
import { SnapshotNotice } from './SnapshotNotice';
import { useTopPad } from '../state/useTopPad';
import { columnStyle, mainButtonStyle } from '../navigation/layout';
import { countKind, countNote, countText } from '../state/countState';
import { herdBack } from '../navigation/backLevels';
import { ListDetail } from '../navigation/ListDetail';
import { useLayout } from '../navigation/useLayout';
import { useHerdSelection } from '../state/herdSelection';
import { animalGone, detailKind, leavingTwoPane, rowTap } from '../navigation/herdPane';
import { AnimalDetail } from './AnimalProfileScreen';
import { useHardwareBack } from '../state/useHardwareBack';

export const HerdScreen: React.FC<{ navigation: any }> = ({ navigation }) => {
  const t = useTheme();
  const { t: tr, fmt } = useI18n();
  const { colors, spacing, typography, hit } = t;
  const styles = useMemo(() => createStyles(t), [t]);
  const topPad = useTopPad();
  const [filter, setFilter] = useState<'all' | AnimalStatus>('all');
  const [search, setSearch] = useState('');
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

  const penName = (id: string | null) => (id ? pens.data?.find((p) => p.id === id)?.name ?? tr('pen.default') : tr('pen.none'));
  const all = animals.data ?? [];
  // unknown is not zero: a dash until a successful response, "outdated" after a failed refresh
  const herdKind = countKind(animals);
  const herdNote = countNote(herdKind);
  const q = search.trim().toLowerCase();
  const searchMatches = q
    ? all.filter((a) => a.name.toLowerCase().includes(q) || a.tag.toLowerCase().includes(q))
    : all;
  const filtered = filter === 'all' ? searchMatches : searchMatches.filter((a) => a.status === filter);
  const emptyState = animals.loading || animals.error
    ? null
    : getHerdEmptyState(all.length, searchMatches.length, filtered.length);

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

  const list = (
    <View style={[styles.container, { paddingTop: topPad }]}>
      <View style={styles.headerRow}>
        <Text accessibilityRole="header" style={typography.title1}>{tr('herd.title', { n: countText(herdKind, all.length) })}{herdNote ? ` · ${tr(herdNote)}` : ''}</Text>
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          {canEditBoundaries && all.length > 0 && (
            <TouchableOpacity
              style={[styles.actionButton, styles.actionButtonAlt]}
             
              onPress={() => (selecting ? stopSelecting() : setSelecting(true))}
              accessibilityRole="button"
            >
              <Text style={[styles.actionButtonText, { color: colors.primary }]}>{tr(selecting ? 'common.cancel' : 'herd.select')}</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity style={styles.actionButton} onPress={() => navigation.navigate('AddAnimal')} accessibilityRole="button">
            <Text style={styles.actionButtonText}>{tr('herd.add')}</Text>
          </TouchableOpacity>
        </View>
      </View>

      <SnapshotNotice snapshots={[animals.snapshot, pens.snapshot, gateways.snapshot]} saveFailed={animals.snapshotSaveFailed || pens.snapshotSaveFailed || gateways.snapshotSaveFailed} />
      {!animals.loading && !animals.error && <PositionsBanner animals={all} gateways={gateways.data ?? null} gatewaysFailed={!!gateways.error} />}

      <View style={styles.searchBar}>
        <TextInput
          style={styles.searchInput}
          placeholder={tr('herd.search.placeholder')}
          placeholderTextColor={colors.ink3}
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

      <View style={{ marginBottom: spacing.md }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
          {(['all', 'ok', 'danger', 'warning', 'offline'] as const).map((st) => (
            <TouchableOpacity
              key={st}
              style={[styles.filterChip, filter === st && styles.filterChipActive]}
             
              onPress={() => setFilter(st)}
              accessibilityRole="button"
              accessibilityState={{ selected: filter === st }}
              {...({ 'aria-pressed': filter === st } as object)}
            >
              <Text style={[styles.chipText, filter === st && styles.chipTextActive]}>
                {st === 'all' ? tr('herd.chip.all') : statusLabel(tr, st)}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      </View>

      <StateBox
        loading={animals.loading && !animals.data}
        error={animals.error}
        empty={emptyState ? tr(`herd.empty.${emptyState}` as const) : null}
        onRetry={animals.reload}
        emptyAction={emptyState && emptyState !== 'emptyHerd' && (
          <TouchableOpacity
            style={[styles.actionButton, styles.clearFiltersButton]}
            onPress={clearFilters}
            accessibilityRole="button"
          >
            <Text style={styles.actionButtonText}>{tr('herd.clearFilters')}</Text>
          </TouchableOpacity>
        )}
      />

      <FlatList
        keyboardShouldPersistTaps="handled"
        data={filtered}
        keyExtractor={(item) => item.id}
        refreshing={animals.loading && !!animals.data}
        onRefresh={animals.reload}
        renderItem={({ item }) => (
          <TouchableOpacity
            style={[styles.row, two && !selecting && sel.id === item.id && styles.rowSelected]}
            accessibilityRole={selecting ? 'checkbox' : 'button'}
            accessibilityState={selecting ? { checked: selected.includes(item.id) } : two ? { selected: sel.id === item.id } : undefined}
            {...(two && !selecting ? ({ 'aria-selected': sel.id === item.id } as object) : {})}
            onPress={() => {
              const act = rowTap(two, selecting);
              if (act === 'toggle') setSelected((s) => toggleId(s, item.id));
              else if (act === 'select') sel.select(item.id);
              else navigation.navigate('Profile', { animalId: item.id, from: 'herd' });
            }}
            onLongPress={canEditBoundaries && !selecting ? () => { setSelecting(true); setSelected([item.id]); } : undefined}
          >
            {selecting && (selected.includes(item.id)
              ? <CheckSquare color={colors.primary} size={t.fs(26)} weight="fill" />
              : <Square color={colors.ink3} size={t.fs(26)} weight="regular" />)}
            <StatusMark
              status={item.status}
              size={t.sz(18)}
              color={item.status === 'ok' ? colors.okDot : item.status === 'danger' ? colors.signal : item.status === 'offline' ? colors.offline : colors.warning}
            />
            <View style={styles.rowMain}>
              <Text style={styles.rowTitle} numberOfLines={1}>{item.name}</Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                {item.isDemo && <DemoBadge />}
                <Text style={[styles.rowSub, { flexShrink: 1 }]} numberOfLines={1} ellipsizeMode="tail">{tr('herd.rowSub', { tag: item.tag, pen: penName(item.penId) })}</Text>
              </View>
              <Text style={styles.rowStatus} numberOfLines={1}>{statusLabel(tr, item.status)}</Text>
            </View>
            <Text style={styles.rowTime} numberOfLines={1}>{fmt.ago(item.lastSeenAt)}</Text>
          </TouchableOpacity>
        )}
      />
      {selecting && !two && (
        <View style={styles.selectBar}>
          <Text style={[typography.caption, { color: colors.ink2 }]}>{tr('herd.selected', { n: picked.length })}</Text>
          <TouchableOpacity
            style={[styles.steerBtn, picked.length === 0 && styles.steerBtnOff]}
            disabled={picked.length === 0}
           
            onPress={steer}
            accessibilityRole="button"
            accessibilityState={{ disabled: picked.length === 0 }}
          >
            <Text style={[styles.actionButtonText, { fontSize: typography.bodyL.fontSize }, picked.length === 0 && { color: colors.disabledText }]}>{tr('herd.steer')}</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );

  const kind = detailKind(selecting, sel.id, sel.gone);
  const detail =
    kind === 'selection' ? (
      <View style={[styles.detailBox, { paddingTop: topPad }]}>
        <Text accessibilityRole="header" style={typography.title1}>{tr('herd.selected', { n: picked.length })}</Text>
        <View style={{ gap: spacing.xs }}>
          {picked.map((id) => (
            <Text key={id} style={typography.body} numberOfLines={1}>{all.find((a) => a.id === id)?.name ?? id}</Text>
          ))}
        </View>
        <TouchableOpacity style={[styles.steerBtn, picked.length === 0 && styles.steerBtnOff, mainButtonStyle(layout.w)]} disabled={picked.length === 0} onPress={steer} accessibilityRole="button" accessibilityState={{ disabled: picked.length === 0 }}>
          <Text style={[styles.actionButtonText, { fontSize: typography.bodyL.fontSize, textAlign: 'center' }, picked.length === 0 && { color: colors.disabledText }]}>{tr('herd.steer')}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[styles.actionButton, styles.actionButtonAlt, mainButtonStyle(layout.w)]} onPress={stopSelecting} accessibilityRole="button">
          <Text style={[styles.actionButtonText, { color: colors.primary, textAlign: 'center' }]}>{tr('common.cancel')}</Text>
        </TouchableOpacity>
      </View>
    ) : kind === 'animal' && sel.id ? (
      <AnimalDetail key={`${user?.id ?? ''}|${farmId ?? ''}|${sel.id}`} animalId={sel.id} navigation={navigation} showBack={false} onChanged={() => void animals.reload()} focusHeading={sel.focusId === sel.id} onFocused={sel.focusDone} />
    ) : (
      <View style={[styles.detailBox, { paddingTop: topPad }]}>
        <Text accessibilityLiveRegion="polite" style={[typography.body, { color: colors.ink2 }]}>{tr(kind === 'gone' ? 'herd.detail.gone' : 'herd.detail.empty')}</Text>
      </View>
    );

  return <ListDetail panes={layout.panes} list={list} detail={detail} />;
};

const createStyles = ({ colors, spacing, radius, typography, sizes, sz, fs, lh, hairline }: Theme) =>
  StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.surface0,
    ...columnStyle('list'),
    paddingHorizontal: spacing.lg,
  },
  detailBox: { flex: 1, paddingHorizontal: spacing.lg, gap: spacing.md },
  rowSelected: { borderColor: colors.primary, borderWidth: 2 },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.md },
  actionButton: { backgroundColor: colors.primary, minHeight: sizes.touch, minWidth: sizes.touch, justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: radius.md },
  actionButtonAlt: { backgroundColor: colors.surface1 },
  selectBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, paddingVertical: spacing.md, paddingBottom: spacing.lg },
  steerBtn: { minHeight: sizes.btnSm, minWidth: sizes.touch, justifyContent: 'center', paddingHorizontal: spacing.xl, borderRadius: radius.btn, backgroundColor: colors.primary },
  steerBtnOff: { backgroundColor: colors.surface1 },
  actionButtonText: { ...typography.caption, color: colors.onPrimary, fontWeight: '700' },
  clearFiltersButton: { alignSelf: 'center', minHeight: sizes.touch, minWidth: sizes.touch, justifyContent: 'center' },
  searchBar: {
    backgroundColor: colors.surface1,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    paddingHorizontal: spacing.md,
    minHeight: sizes.touch, minWidth: sizes.touch,
    justifyContent: 'center',
    marginBottom: spacing.md,
  },
  searchInput: {
    ...typography.body,
    color: colors.ink,
    minHeight: sizes.touch, minWidth: sizes.touch, // the whole field is the tap target, not only the text line
  },
  filterRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  filterChip: {
    minHeight: sizes.touch, minWidth: sizes.touch,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    backgroundColor: colors.surface1,
  },
  filterChipActive: {
    backgroundColor: colors.primary,
  },
  chipText: {
    ...typography.caption,
    color: colors.ink2,
  },
  chipTextActive: {
    color: colors.onPrimary,
    fontWeight: '700',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface1,
    borderRadius: radius.md,
    padding: spacing.md,
    marginBottom: spacing.sm,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    gap: spacing.md,
  },
  rowStatus: { ...typography.caption, color: colors.ink2, fontWeight: '600' },
  rowMain: {
    flex: 1,
    minWidth: 0,
  },
  rowTitle: {
    ...typography.bodyL,
  },
  rowSub: {
    ...typography.caption,
    color: colors.ink2,
    marginTop: sz(2),
  },
  rowTime: {
    ...typography.caption,
    color: colors.ink3,
    flexShrink: 0,
  },
});

