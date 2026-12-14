import React, { useCallback, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, FlatList, TouchableOpacity, ScrollView, ActivityIndicator } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useTheme, Theme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { api } from '../services/api';
import { errorText } from '../services/errors';
import { alertPatchErrorTx, alertPatchNeedsRefresh, cardErrorVisible, type CardError } from '../services/alertStatus';
import { useAlertHistory } from '../state/useAlertHistory';
import { useSession } from '../state/session';
import { StateBox, DemoBadge } from '../components';
import type { AlertItem } from '../types';
import { KNOWN_ALERT_TYPES, alertDetail, alertTitle, matchesAlertFilter, type AlertFilter } from '../services/hw';
import { useTopPad } from '../state/useTopPad';
import { ListDetail } from '../navigation/ListDetail';
import { useLayout } from '../navigation/useLayout';
import { useAlertSelection } from '../state/alertSelection';
import { resolveAlertPane } from '../services/alertView';
import { listBack } from '../navigation/backLevels';
import { useHardwareBack } from '../state/useHardwareBack';
import { AlertDetail, alertStatusKey } from './AlertDetail';

const ALWAYS_CHIPS: AlertFilter[] = ['GEOFENCE_BREACH', 'GEOFENCE_RETURN'];

export const AlertsScreen: React.FC<{ navigation: any }> = ({ navigation }) => {
  const t = useTheme();
  const { t: tr, tx: txt, fmt, lang } = useI18n();
  const { colors, spacing, typography } = t;
  const styles = useMemo(() => createStyles(t), [t]);
  const { user, farmId } = useSession();
  const { snap, refresh, more, bind } = useAlertHistory(`${user?.id ?? ''}/${farmId ?? ''}`);
  const layout = useLayout();
  const two = layout.panes !== null;
  const sel = useAlertSelection();
  // the last copy of the selected event: it stands in for the event while a refresh is running and after it has gone from the records
  const remembered = useRef<AlertItem | null>(null);
    const [filterState, setFilterState] = useState<{ key: string; value: AlertFilter }>({ key: '', value: 'all' });
  const key = `${user?.id ?? ''}/${farmId ?? ''}`;
  // the filter belongs to one user/farm pair: a stale one is ignored before the new farm is shown
  const filter: AlertFilter = filterState.key === key ? filterState.value : 'all';
  const setFilter = (value: AlertFilter) => setFilterState({ key, value });

  // one stable callback: refresh on mount, on every focus and when the instance changes
  useFocusEffect(
    useCallback(() => {
      refresh();
    }, [refresh, key]),
  );

  // ids with a PATCH in flight: the ref blocks a double tap before the state re-renders
  const pendingRef = useRef(new Set<string>());
  const [pending, setPending] = useState<string[]>([]);
  // a PATCH error belongs to one card of one user/farm pair
  const [cardError, setCardError] = useState<CardError | null>(null);
  const setStatus = async (id: string, status: 'ACKNOWLEDGED' | 'RESOLVED') => {
    if (pendingRef.current.has(id)) return;
    pendingRef.current.add(id);
    setPending([...pendingRef.current]);
    setCardError(null);
    const target = bind(); // the list that was open when the button was pressed
    const forKey = key;
    const statusBefore = snap.items.find((x) => x.id === id)?.status ?? '';
    try {
      const updated = await api.setAlertStatus(id, status);
      target.update(updated); // the server's row is authoritative: no walk per tap
    } catch (e) {
      setCardError({ key: forKey, id, text: alertPatchErrorTx(e), status: statusBefore });
      // the alert is gone or already changed elsewhere: the list is stale
      if (alertPatchNeedsRefresh(e)) target.refresh();
    } finally {
      pendingRef.current.delete(id);
      setPending([...pendingRef.current]);
    }
  };

  const all = snap.items;
  const found = sel.id ? all.find((a) => a.id === sel.id) : undefined;
  if (found) remembered.current = found;
  const pane = resolveAlertPane(sel.id, all, remembered.current, snap.loaded, snap.loading !== null);
  useHardwareBack(navigation, () => {
    if (listBack(false, two && !!sel.id) === 'leave') return false;
    sel.close();
    return true;
  });
  const items = all.filter((a) => matchesAlertFilter(a.type, filter));
  const hasOther = all.some((a) => matchesAlertFilter(a.type, 'other'));
  const chips: AlertFilter[] = [
    'all',
    ...ALWAYS_CHIPS,
    ...KNOWN_ALERT_TYPES.filter((x) => !ALWAYS_CHIPS.includes(x) && (all.some((a) => a.type === x) || filter === x)),
    ...(hasOther || filter === 'other' ? (['other'] as const) : []),
  ];
  const firstLoad = !snap.loaded;
  const busyMore = snap.loading === 'more';
  const topPad = useTopPad(spacing.md);
  const stale = snap.loaded && !!snap.refreshError;

  const button = (label: string, onPress: () => void, disabled = false) => (
    <TouchableOpacity
      style={[styles.moreBtn, disabled && { opacity: 0.6 }]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled, busy: disabled }}
    >
      {disabled ? <ActivityIndicator color={colors.onPrimary} /> : <Text style={[typography.bodyL, { color: colors.onPrimary }]}>{label}</Text>}
    </TouchableOpacity>
  );

  const header = (
    <View>
      <Text accessibilityRole="header" style={[typography.title1, styles.header]}>
        {tr('nav.alerts')}
      </Text>
      <View style={styles.notice}>
        <Text style={[typography.bodySm, { color: colors.ink }]}>{tr('alerts.urgencyNotice')}</Text>
      </View>
      <View style={{ marginBottom: spacing.md }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow} accessibilityLabel={tr('alerts.filter.a11y')}>
          {chips.map((c) => (
            <TouchableOpacity
              key={c}
              style={[styles.filterChip, filter === c && styles.filterChipActive]}
              onPress={() => setFilter(c)}
              accessibilityRole="button"
              accessibilityState={{ selected: filter === c }}
            >
              <Text style={[styles.chipText, filter === c && styles.chipTextActive]}>{c === 'all' ? tr('alerts.filter.all') : c === 'other' ? tr('alerts.filter.other') : alertTitle(tr, c)}</Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
        {filter !== 'all' && snap.next && (
          <Text style={[typography.caption, { color: colors.ink2, marginTop: spacing.sm }]}>{tr('alerts.filterCaption')}</Text>
        )}
      </View>
    </View>
  );

  const empty = firstLoad ? (
    <StateBox
      loading={snap.loading !== null || !snap.refreshError}
      error={snap.loading === null && snap.refreshError ? errorText(snap.refreshError, tr) : null}
      onRetry={() => refresh()}
    />
  ) : items.length === 0 && snap.next ? (
    <StateBox empty={tr('alerts.empty.noMatchLoaded')} />
  ) : items.length === 0 && !snap.loop ? (
    <StateBox empty={all.length ? tr('alerts.empty.noneOfType') : tr('alerts.empty.none')} />
  ) : null;

  const footer = !snap.loaded ? null : snap.loop ? (
    <View style={styles.footer}>
      <Text style={[typography.body, { color: colors.ink, textAlign: 'center' }]}>{tr('alerts.loopIncomplete')}</Text>
      {button(tr('alerts.reload'), () => refresh({ reset: true }), snap.loading === 'refresh')}
    </View>
  ) : snap.moreError ? (
    <View style={styles.footer}>
      <Text style={[typography.body, { color: colors.signal, textAlign: 'center' }]}>{tr('alerts.moreFailed')}</Text>
      {button(tr('common.retry'), more, busyMore || snap.loading !== null)}
    </View>
  ) : snap.next ? (
    <View style={styles.footer}>{button(tr('alerts.loadMore'), more, busyMore || snap.loading !== null)}</View>
  ) : null;

  const list = (
    <View style={styles.container}>
      {stale && (
        // outside the scrolling list: visible however deep the user has scrolled
        <View style={[styles.column, { paddingTop: topPad }]}>
          <View style={styles.staleBar} accessibilityLiveRegion="polite">
            <Text style={[typography.caption, { color: colors.ink, flex: 1 }]}>{tr('alerts.stale')}</Text>
            <TouchableOpacity style={styles.staleBtn} onPress={() => refresh()} disabled={snap.loading === 'refresh'} accessibilityRole="button" accessibilityState={{ disabled: snap.loading === 'refresh', busy: snap.loading === 'refresh' }}>
              <Text style={[typography.caption, { color: colors.onPrimary, fontWeight: '700' }]}>{tr('common.retry')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}
      <FlatList
        data={items}
        keyExtractor={(item) => item.id}
        refreshing={snap.loading === 'refresh'}
        onRefresh={() => refresh()}
        contentContainerStyle={[styles.column, { paddingTop: stale ? spacing.sm : topPad, paddingBottom: spacing.xl }]}
        // keep the visible row when events are inserted above (RN adds the header offset itself); no autoscroll, pull-to-refresh at the top stays
        maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
        ListHeaderComponent={header}
        ListEmptyComponent={empty}
        ListFooterComponent={footer}
        extraData={two ? sel.id : null}
        renderItem={({ item }) => {
          const critical = item.severity === 'CRITICAL';
          const warning = item.severity === 'WARNING';
          const busy = pending.includes(item.id);
          const err = cardErrorVisible(cardError, key, item);
          if (two) {
            // two panes: the row only chooses the event; time, place and actions are in the right pane
            const chosen = sel.id === item.id;
            const text = alertDetail(tr, fmt, lang, item);
            const statusWord = tr(alertStatusKey(item.status));
            return (
              <TouchableOpacity
                testID={`alert-row-${item.id}`}
                style={[styles.card, critical && styles.cardDanger, warning && styles.cardWarning, chosen && styles.cardChosen]}
                accessibilityRole="button"
                accessibilityState={{ selected: chosen }}
                {...({ 'aria-selected': chosen } as object)}
                onPress={() => sel.select(item.id)}
              >
                <View style={styles.cardHeader}>
                  <Text style={[typography.bodyL, { flexShrink: 1, color: critical ? colors.signal : warning ? colors.warning : colors.ink }]}>{alertTitle(tr, item.type)}</Text>
                  {item.isDemo && <DemoBadge />}
                  <Text style={styles.cardTime}>{fmt.ago(item.createdAt)}</Text>
                </View>
                {!!text && <Text style={[typography.body, { color: colors.ink, marginVertical: spacing.xs }]} numberOfLines={2}>{text}</Text>}
                <Text style={[typography.caption, { color: colors.ink2 }]}>{statusWord}</Text>
              </TouchableOpacity>
            );
          }
          return (
            <View style={[styles.card, critical && styles.cardDanger, warning && styles.cardWarning]}>
              <View style={styles.cardHeader}>
                <Text
                  style={[
                    typography.bodyL,
                    { flexShrink: 1, color: critical ? colors.signal : warning ? colors.warning : colors.ink },
                  ]}
                >
                  {alertTitle(tr, item.type)}
                </Text>
                {item.isDemo && <DemoBadge />}
                <Text style={styles.cardTime}>{fmt.ago(item.createdAt)}</Text>
              </View>
              {!!alertDetail(tr, fmt, lang, item) && (
                <Text style={[typography.body, { color: colors.ink, marginVertical: spacing.xs }]}>{alertDetail(tr, fmt, lang, item)}</Text>
              )}
              {err && (
                <Text accessibilityLiveRegion="polite" style={[typography.caption, { color: colors.signal, marginTop: spacing.xs }]}>
                  {txt(err)}
                </Text>
              )}
              <View style={styles.actions}>
                {item.animalId && (
                  <TouchableOpacity
                    style={styles.btnSecondary}
                    accessibilityRole="button"
                    onPress={() => navigation.navigate('Profile', { animalId: item.animalId })}
                  >
                    <Text style={styles.btnText}>{tr('common.profile')}</Text>
                  </TouchableOpacity>
                )}
                {item.status === 'ACTIVE' && (
                  <TouchableOpacity style={[styles.btnSecondary, busy && styles.btnBusy]} disabled={busy} accessibilityRole="button" accessibilityState={{ disabled: busy, busy }} onPress={() => setStatus(item.id, 'ACKNOWLEDGED')}>
                    <Text style={styles.btnText}>{tr('alerts.ack')}</Text>
                  </TouchableOpacity>
                )}
                {item.status !== 'RESOLVED' && (
                  <TouchableOpacity style={[styles.btnPrimary, busy && styles.btnBusy]} disabled={busy} accessibilityRole="button" accessibilityState={{ disabled: busy, busy }} onPress={() => setStatus(item.id, 'RESOLVED')}>
                    <Text style={styles.btnPrimaryText}>{tr('alerts.close')}</Text>
                  </TouchableOpacity>
                )}
              </View>
            </View>
          );
        }}
      />
    </View>
  );

  const detail =
    pane.kind === 'empty' ? (
      <View style={[styles.detailBox, { paddingTop: topPad }]}>
        <Text accessibilityLiveRegion="polite" style={[typography.body, { color: colors.ink2 }]}>{tr('alerts.detail.empty')}</Text>
      </View>
    ) : (
      <AlertDetail
        key={`${user?.id ?? ''}|${farmId ?? ''}|${pane.item.id}`}
        item={pane.item}
        stale={pane.kind === 'stale'}
        busy={pending.includes(pane.item.id)}
        error={cardErrorVisible(cardError, key, pane.item)}
        navigation={navigation}
        onStatus={setStatus}
        focusHeading={sel.focusId === pane.item.id}
        onFocused={sel.focusDone}
      />
    );

  return <ListDetail panes={layout.panes} list={list} detail={detail} />;
};

const createStyles = ({ colors, spacing, radius, typography, sizes, sz, fs, lh, hairline }: Theme) => {
  const touchMin = Math.max(48, sizes.touch); // a real 48 dp even when the theme shrinks sizes on a 320 dp window
  return StyleSheet.create({
  staleBar: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, backgroundColor: colors.surface2, borderRadius: radius.md, paddingLeft: spacing.md, paddingVertical: spacing.xs, paddingRight: spacing.xs },
  staleBtn: { minHeight: touchMin, paddingHorizontal: spacing.md, borderRadius: radius.btn, backgroundColor: colors.primary, justifyContent: 'center' },
  filterRow: { gap: spacing.sm, paddingRight: spacing.lg },
  filterChip: { minHeight: touchMin, paddingHorizontal: spacing.md, borderRadius: radius.pill, backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.borderSubtle, justifyContent: 'center', alignItems: 'center', minWidth: touchMin },
  filterChipActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { ...typography.caption, color: colors.ink, textAlign: 'center' },
  chipTextActive: { color: colors.onPrimary, fontWeight: '700' },
  container: {
    flex: 1,
    backgroundColor: colors.surface0,
  },
  column: {
    width: '100%',
    maxWidth: 640,
    alignSelf: 'center',
    paddingHorizontal: spacing.lg,
  },
  notice: {
    backgroundColor: colors.surface1,
    borderRadius: radius.md,
    padding: spacing.md,
    marginBottom: spacing.lg,
  },
  footer: { gap: spacing.md, alignItems: 'stretch', paddingTop: spacing.sm },
  moreBtn: {
    minHeight: touchMin,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.btn,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  header: {
    marginBottom: spacing.lg,
  },
  card: {
    backgroundColor: colors.surface1,
    borderRadius: radius.md,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    marginBottom: spacing.md,
  },
  cardDanger: {
    borderLeftWidth: sz(4),
    borderLeftColor: colors.signal,
  },
  cardChosen: { borderColor: colors.primary, borderWidth: 2 },
  detailBox: { flex: 1, paddingHorizontal: spacing.lg },
  cardWarning: {
    borderLeftWidth: sz(4),
    borderLeftColor: colors.warning,
  },
  cardHeader: {
    flexDirection: 'row',
    gap: spacing.sm,
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  cardTime: {
    ...typography.caption,
    color: colors.ink3,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  btnBusy: { opacity: 0.6 },
  btnSecondary: {
    minHeight: touchMin,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.surface2,
    borderRadius: radius.sm,
  },
  btnPrimary: {
    minHeight: touchMin,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.primary,
    borderRadius: radius.sm,
  },
  btnText: {
    ...typography.caption,
    color: colors.ink,
  },
  btnPrimaryText: {
    ...typography.caption,
    color: colors.onPrimary,
    fontWeight: '700',
  },
});
}
