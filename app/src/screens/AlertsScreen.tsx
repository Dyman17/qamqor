import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, FlatList, ScrollView } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Bell } from 'phosphor-react-native/lib/module/icons/Bell';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { api } from '../services/api';
import { errorText } from '../services/errors';
import { alertPatchErrorTx, alertPatchNeedsRefresh, cardErrorVisible, type CardError } from '../services/alertStatus';
import { useAlertHistory } from '../state/useAlertHistory';
import { usePolling } from '../state/usePolling';
import { useSession } from '../state/session';
import { usePush } from '../push/PushProvider';
import { actionLabel, usePushAction } from '../push/PushControls';
import { pushAlertsText } from '../push/texts';
import { alertsPlacement } from '../push/state';
import { StateBox, DemoBadge } from '../components';
import type { AlertItem } from '../types';
import { KNOWN_ALERT_TYPES, alertDetail, alertTitle, matchesAlertFilter, type AlertFilter } from '../services/hw';
import { useTopPad } from '../state/useTopPad';
import { columnStyle } from '../navigation/layout';
import { ListDetail } from '../navigation/ListDetail';
import { useLayout } from '../navigation/useLayout';
import { useAlertSelection } from '../state/alertSelection';
import { resolveAlertPane } from '../services/alertView';
import { listBack } from '../navigation/backLevels';
import { leavingTwoPane, paneAnimalId } from '../navigation/herdPane';
import { useHardwareBack } from '../state/useHardwareBack';
import { SettingsLink } from '../ui/SettingsLink';
import { Banner, Button, Chip, Divider, EmptyState, ListRow, TopBar } from '../ui';
import { AlertDetail, alertStatusKey } from './AlertDetail';
import { AlertMark, alertInk } from './alertRow';

const ALWAYS_CHIPS: AlertFilter[] = ['GEOFENCE_BREACH', 'GEOFENCE_RETURN'];

export const AlertsScreen: React.FC<{ navigation: any }> = ({ navigation }) => {
  const { colors, typography } = useTheme();
  const { t: tr, tx: txt, fmt, lang } = useI18n();
  const { user, farmId } = useSession();
  const push = usePush();
  const runPush = usePushAction(navigation);
  const pushText = pushAlertsText(push.state, tr);
  const place = alertsPlacement(push.state, push.consent);
  const key = `${user?.id ?? ''}/${farmId ?? ''}`;
  const { snap, refresh, more, bind } = useAlertHistory(key);
  const layout = useLayout();
  const two = layout.panes !== null;
  const sel = useAlertSelection();
  // the last copy of the selected event: it stands in for the event while a refresh is running and after it has gone from the records
  const remembered = useRef<AlertItem | null>(null);
  const [filterState, setFilterState] = useState<{ key: string; value: AlertFilter }>({ key: '', value: 'all' });
  // the filter belongs to one user/farm pair: a stale one is ignored before the new farm is shown
  const filter: AlertFilter = filterState.key === key ? filterState.value : 'all';
  const setFilter = (value: AlertFilter) => setFilterState({ key, value });
  const topPad = useTopPad(0);

  // one stable callback: refresh on mount, on every focus and when the instance changes
  useFocusEffect(
    useCallback(() => {
      refresh();
    }, [refresh, key]),
  );

  // fresh alerts while the screen is open (and at once when the app comes back to the foreground)
  usePolling(navigation, [async () => { await refresh(); return true; }]);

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
  const items = all.filter((a) => matchesAlertFilter(a.type, filter));
  // two panes: the chosen event, or until one is chosen the first row (derived: nothing is pushed, nothing takes focus)
  const shownId = paneAnimalId(two, false, sel.id, false, items[0]?.id ?? null);
  const found = shownId ? all.find((a) => a.id === shownId) : undefined;
  if (found) remembered.current = found;
  const pane = resolveAlertPane(shownId, all, remembered.current, snap.loaded, snap.loading !== null);
  useHardwareBack(navigation, () => {
    if (listBack(false, two && !!sel.id) === 'leave') return false;
    sel.close();
    return true;
  });
  // 840 -> 839 with an event chosen: it becomes the stack screen (back returns here, to the list)
  const prevTwo = useRef(two);
  useEffect(() => {
    const was = prevTwo.current;
    prevTwo.current = two;
    if (leavingTwoPane(was, two, sel.id, navigation.isFocused?.() ?? true, false) && remembered.current?.id === sel.id) {
      navigation.navigate('Alert', { alertId: sel.id, item: remembered.current, from: 'alerts' });
    }
  }, [two]);

  const hasOther = all.some((a) => matchesAlertFilter(a.type, 'other'));
  const chips: AlertFilter[] = [
    'all',
    ...ALWAYS_CHIPS,
    ...KNOWN_ALERT_TYPES.filter((x) => !ALWAYS_CHIPS.includes(x) && (all.some((a) => a.type === x) || filter === x)),
    ...(hasOther || filter === 'other' ? (['other'] as const) : []),
  ];
  const firstLoad = !snap.loaded;
  const busyMore = snap.loading === 'more';
  const stale = snap.loaded && !!snap.refreshError;

  const header = (
    <View>
      <TopBar title={tr('nav.alerts')} end={<SettingsLink navigation={navigation} />} />
      {pushText && place === 'banner' ? <Banner testID="alerts-push-banner" compact={push.state === 'unavailable'} kind={push.state === 'failed' ? 'danger' : push.state === 'unavailable' ? 'neutral' : 'warning'} text={pushText.text} actionLabel={actionLabel(pushText.action, tr) ?? undefined} onAction={() => runPush(pushText.action)} /> : null}
      {stale ? (
        // outside the scrolling content of the rows: visible however deep the user has scrolled
        <Banner kind="neutral" text={tr('alerts.stale')} actionLabel={tr('common.retry')} onAction={() => refresh()} />
      ) : null}
      {/* filters over nothing are noise: no chips while the farm has no alerts at all */}
      {snap.loaded && all.length === 0 && filter === 'all' ? null : (
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 0 }} contentContainerStyle={{ columnGap: 8, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 8, minHeight: 56 }} accessibilityLabel={tr('alerts.filter.a11y')}>
        {chips.map((c) => (
          <Chip key={c} selected={filter === c} onPress={() => setFilter(c)} label={c === 'all' ? tr('alerts.filter.all') : c === 'other' ? tr('alerts.filter.other') : c === 'GEOFENCE_RETURN' ? tr('alerts.chip.return') : alertTitle(tr, c)} />
        ))}
      </ScrollView>
      )}
      {filter !== 'all' && snap.next ? <Text style={[typography.bodySm, { color: colors.ink2, paddingHorizontal: 16, paddingBottom: 8 }]}>{tr('alerts.filterCaption')}</Text> : null}
    </View>
  );

  const empty = firstLoad ? (
    <StateBox
      loading={snap.loading !== null || !snap.refreshError}
      error={snap.loading === null && snap.refreshError ? errorText(snap.refreshError, tr) : null}
      onRetry={() => refresh()}
      rows={5}
    />
  ) : items.length === 0 && snap.next ? (
    <StateBox empty={tr('alerts.empty.noMatchLoaded')} />
  ) : items.length === 0 && !snap.loop ? (
    all.length ? (
      <StateBox empty={tr('alerts.empty.noneOfType')} />
    ) : (
      <EmptyState icon={Bell} title={tr('alerts.empty.none')} text={tr('alerts.empty.hint')} />
    )
  ) : null;

  const footer = !snap.loaded ? null : (
    <View style={{ paddingBottom: 32 }}>
      {pushText && place === 'line' ? (
        <View testID="alerts-push-line" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 4, paddingHorizontal: 16, paddingTop: 16 }}>
          <Text style={[typography.bodySm, { color: colors.ink2, flexShrink: 1 }]}>{pushText.text}</Text>
          {pushText.action ? <Button testID="alerts-push-enable" size="sm" variant="text" label={actionLabel(pushText.action, tr) ?? ''} onPress={() => runPush(pushText.action)} /> : null}
        </View>
      ) : null}
      {snap.loop ? (
        <View style={{ rowGap: 8, paddingHorizontal: 16, paddingTop: 16, alignItems: 'flex-start' }}>
          <Text style={typography.body}>{tr('alerts.loopIncomplete')}</Text>
          <Button variant="tonal" size="sm" label={tr('alerts.reload')} loading={snap.loading === 'refresh'} onPress={() => refresh({ reset: true })} />
        </View>
      ) : snap.moreError ? (
        <View style={{ rowGap: 8, paddingHorizontal: 16, paddingTop: 16, alignItems: 'flex-start' }}>
          <Text accessibilityLiveRegion="polite" style={[typography.body, { color: colors.danger }]}>{tr('alerts.moreFailed')}</Text>
          <Button variant="tonal" size="sm" label={tr('common.retry')} loading={busyMore} disabled={snap.loading !== null} onPress={more} />
        </View>
      ) : snap.next ? (
        <View style={{ paddingHorizontal: 16, paddingTop: 16, alignItems: 'flex-start' }}>
          <Button variant="tonal" size="sm" label={tr('alerts.loadMore')} loading={busyMore} disabled={snap.loading !== null} onPress={more} />
        </View>
      ) : null}
    </View>
  );

  const list = (
    <View style={{ flex: 1, backgroundColor: colors.surface0, ...columnStyle('list'), paddingTop: topPad }}>
      <FlatList
        data={items}
        keyExtractor={(item) => item.id}
        refreshing={snap.loading === 'refresh'}
        onRefresh={() => refresh()}
        // keep the visible row when events are inserted above (RN adds the header offset itself); no autoscroll, pull-to-refresh at the top stays
        maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
        ListHeaderComponent={header}
        ListEmptyComponent={empty}
        ListFooterComponent={footer}
        ItemSeparatorComponent={() => <Divider inset={56} />}
        extraData={two ? shownId : null}
        renderItem={({ item }) => {
          const busy = pending.includes(item.id);
          const err = cardErrorVisible(cardError, key, item);
          const chosen = two && shownId === item.id;
          const who = item.animalName ?? (item.gatewayName ? item.gatewayName : alertDetail(tr, fmt, lang, item));
          const sub = [who, item.status === 'ACTIVE' ? '' : tr(alertStatusKey(item.status))].filter(Boolean).join(' · ');
          const ink = alertInk(item, { danger: colors.danger, warning: colors.warning, ink: colors.ink, ink2: colors.ink2 });
          const ago = fmt.ago(item.createdAt);
          return (
            <ListRow
              testID={`alert-row-${item.id}`}
              selected={chosen}
              leading={<AlertMark item={item} />}
              trailing={<Text style={[typography.caption, typography.tabular, { fontWeight: '400', color: colors.ink2 }]}>{ago}</Text>}
              accessibilityRole="button"
              accessibilityLabel={[alertTitle(tr, item.type), sub, ago].filter(Boolean).join(', ')}
              accessibilityState={two ? { selected: chosen } : undefined}
              {...(two ? { 'aria-selected': chosen } : {})}
              onPress={() => (two ? sel.select(item.id) : navigation.navigate('Alert', { alertId: item.id, item, from: 'alerts' }))}
            >
              <Text style={[typography.bodyL, { fontWeight: '500', color: ink }]}>{alertTitle(tr, item.type)}</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8 }}>
                {item.isDemo && <DemoBadge />}
                {sub ? <Text style={[typography.bodySm, { color: colors.ink2, flexShrink: 1 }]}>{sub}</Text> : null}
              </View>
              {err ? <Text accessibilityLiveRegion="polite" style={[typography.bodySm, { color: colors.danger, paddingTop: 4 }]}>{txt(err)}</Text> : null}
              {!two && item.status === 'ACTIVE' ? (
                <View style={{ paddingTop: 8, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 4, rowGap: 0 }}>
                  <Button testID={`alert-ack-${item.id}`} variant="outlined" size="sm" label={tr('alerts.ack')} loading={busy} onPress={() => setStatus(item.id, 'ACKNOWLEDGED')} />
                  {item.animalId ? (
                    <Button
                      testID={`alert-map-${item.id}`}
                      variant="text"
                      size="sm"
                      label={tr('profile.onMap')}
                      onPress={() => navigation.navigate('Main', { screen: 'Map', params: { screen: 'MapHome', params: { focusAnimalId: item.animalId } } })}
                    />
                  ) : null}
                </View>
              ) : null}
            </ListRow>
          );
        }}
      />
    </View>
  );

  const detail =
    pane.kind === 'empty' ? (
      <View accessibilityLiveRegion="polite" style={{ flex: 1, justifyContent: 'center', paddingTop: topPad, paddingBottom: 48 }}>
        {firstLoad || all.length === 0 ? null : <EmptyState icon={Bell} margin={24} title={tr('alerts.detail.emptyTitle')} text={tr('alerts.detail.empty')} />}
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
        focusHeading={!!sel.id && sel.focusId === pane.item.id}
        onFocused={sel.focusDone}
      />
    );

  return <ListDetail panes={layout.panes} list={list} detail={detail} />;
};
