import React, { useState, useMemo } from 'react';
import { View, Text, StyleSheet, TextInput, FlatList, TouchableOpacity, ScrollView } from 'react-native';
import { useTheme, Theme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { api } from '../services/api';
import { useLoad } from '../state/useLoad';
import { useSession } from '../state/session';
import { CheckSquare } from 'phosphor-react-native/lib/module/icons/CheckSquare';
import { Square } from 'phosphor-react-native/lib/module/icons/Square';
import { toggleId, pruneSelection } from './steerLogic';
import { StateBox, statusLabel, DemoBadge } from '../components';
import { AnimalStatus } from '../types';
import { getHerdEmptyState } from './herdEmptyState';
import { PositionsBanner } from './PositionsBanner';
import { useTopPad } from '../state/useTopPad';
import { columnStyle, mainButtonStyle } from '../navigation/layout';
import { countKind, countNote, countText } from '../state/countState';
import { herdBack } from '../navigation/backLevels';
import { useHardwareBack } from '../state/useHardwareBack';

export const HerdScreen: React.FC<{ navigation: any }> = ({ navigation }) => {
  const t = useTheme();
  const { t: tr, fmt } = useI18n();
  const { colors, spacing, typography, hit } = t;
  const styles = useMemo(() => createStyles(t), [t]);
  const topPad = useTopPad();
  const [filter, setFilter] = useState<'all' | AnimalStatus>('all');
  const [search, setSearch] = useState('');
  const { canEditBoundaries } = useSession();
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const animals = useLoad(() => api.getAnimals(), navigation);
  const pens = useLoad(() => api.getGeofences(), navigation);
  const gateways = useLoad(() => api.getGateways().catch(() => null), navigation);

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
    if (herdBack(selecting) === 'leave') return false;
    stopSelecting();
    return true;
  });
  const steer = () => {
    if (picked.length === 0) return;
    navigation.navigate('Steer', { animalIds: picked });
    stopSelecting();
  };

  const clearFilters = () => {
    setSearch('');
    setFilter('all');
  };

  return (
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

      {!animals.loading && !animals.error && <PositionsBanner animals={all} gateways={gateways.data ?? null} />}

      <View style={styles.searchBar}>
        <TextInput
          style={styles.searchInput}
          placeholder={tr('herd.search.placeholder')}
          placeholderTextColor={colors.ink3}
          value={search}
          onChangeText={setSearch}
          accessibilityLabel={tr('herd.search.a11y')}
        />
      </View>

      <View style={{ marginBottom: spacing.md }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
          {(['all', 'ok', 'danger', 'warning', 'offline'] as const).map((st) => (
            <TouchableOpacity
              key={st}
              style={[styles.filterChip, filter === st && styles.filterChipActive]}
             
              onPress={() => setFilter(st)}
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
        data={filtered}
        keyExtractor={(item) => item.id}
        refreshing={animals.loading && !!animals.data}
        onRefresh={animals.reload}
        renderItem={({ item }) => (
          <TouchableOpacity
            style={styles.row}
            accessibilityRole={selecting ? 'checkbox' : 'button'}
            accessibilityState={selecting ? { checked: selected.includes(item.id) } : undefined}
            onPress={() => (selecting ? setSelected((s) => toggleId(s, item.id)) : navigation.navigate('Profile', { animalId: item.id }))}
            onLongPress={canEditBoundaries && !selecting ? () => { setSelecting(true); setSelected([item.id]); } : undefined}
          >
            {selecting && (selected.includes(item.id)
              ? <CheckSquare color={colors.primary} size={t.fs(26)} weight="fill" />
              : <Square color={colors.ink3} size={t.fs(26)} weight="regular" />)}
            <View
              style={[
                styles.dot,
                {
                  backgroundColor:
                    item.status === 'ok'
                      ? colors.okDot
                      : item.status === 'danger'
                      ? colors.signal
                      : item.status === 'offline'
                      ? colors.offline
                      : colors.warning,
                },
              ]}
            />
            <View style={styles.rowMain}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                <Text style={[styles.rowTitle, { flexShrink: 1 }]} numberOfLines={1}>{item.name}</Text>
                {item.isDemo && <DemoBadge />}
              </View>
              <Text style={styles.rowSub} numberOfLines={1} ellipsizeMode="tail">{tr('herd.rowSub', { tag: item.tag, pen: penName(item.penId) })}</Text>
            </View>
            <Text style={styles.rowTime} numberOfLines={1}>{fmt.ago(item.lastSeenAt)}</Text>
          </TouchableOpacity>
        )}
      />
      {selecting && (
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
};

const createStyles = ({ colors, spacing, radius, typography, sizes, sz, fs, lh, hairline }: Theme) =>
  StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.surface0,
    ...columnStyle('list'),
    paddingHorizontal: spacing.lg,
  },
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
  dot: {
    width: sz(8),
    height: sz(8),
    borderRadius: sz(4),
  },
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

