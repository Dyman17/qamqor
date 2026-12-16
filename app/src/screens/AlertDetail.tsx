import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, ScrollView } from 'react-native';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { api } from '../services/api';
import { useLoad } from '../state/useLoad';
import { alertPatchErrorTx } from '../services/alertStatus';
import { useAlertSelection } from '../state/alertSelection';
import { useLayout } from '../navigation/useLayout';
import { enteringTwoPane } from '../navigation/herdPane';
import { DemoBadge } from '../components';
import { alertDetail, alertTitle } from '../services/hw';
import { eventPlace } from '../services/alertView';
import { focusNode } from '../state/focusNode';
import { useTopPad } from '../state/useTopPad';
import { toMapFences } from '../map/convert';
import { MiniMap } from '../map/MiniMap';
import { outsideFrom } from '../map/outside';
import { outsideLine } from '../services/outsideText';
import { sentence } from '../i18n/sentence';
import { Button, Banner, LabelValueRow, ListRow, TopBar } from '../ui';
import { CaretRight } from 'phosphor-react-native/lib/module/icons/CaretRight';
import { AlertMark, alertInk } from './alertRow';
import type { Tx } from '../i18n/types';
import type { AlertItem } from '../types';

export interface AlertDetailProps {
  item: AlertItem;
  /** the event is not in the current records: the last copy is shown and nothing can be changed */
  stale: boolean;
  busy: boolean;
  error: Tx | null;
  navigation: any;
  onStatus: (id: string, status: 'ACKNOWLEDGED' | 'RESOLVED') => void;
  /** the stack screen has the back arrow; the right pane does not */
  showBack?: boolean;
  focusHeading?: boolean;
  onFocused?: () => void;
}

const STATUS_KEYS = { ACTIVE: 'alerts.status.ACTIVE', ACKNOWLEDGED: 'alerts.status.ACKNOWLEDGED', RESOLVED: 'alerts.status.RESOLVED' } as const;
export const alertStatusKey = (s: string) => (Object.prototype.hasOwnProperty.call(STATUS_KEYS, s) ? STATUS_KEYS[s as keyof typeof STATUS_KEYS] : ('alerts.status.unknown' as const));

/** The event (system.md 8): status and time, the mini-map of the event's own place, the actions, then the facts. One component for the
 *  stack screen (a phone) and the right pane (a tablet). */
export const AlertDetail: React.FC<AlertDetailProps> = ({ item, stale, busy, error, navigation, onStatus, showBack = false, focusHeading, onFocused }) => {
  const { colors, typography } = useTheme();
  const { t: tr, tx: txt, fmt, lang } = useI18n();
  const topPad = useTopPad(0);
  const heading = useRef<Text>(null);
  useEffect(() => {
    if (!focusHeading) return;
    focusNode(heading.current);
    onFocused?.();
  }, [item.id, focusHeading]);

  const margin = showBack ? 16 : 24;
  const place = eventPlace(item);
  const isBase = item.type === 'GATEWAY_OFFLINE' || item.type === 'GATEWAY_RESTORED';
  const text = alertDetail(tr, fmt, lang, item);
  const actionsOff = stale || busy;
  // the pen is drawn only when the event names exactly one pen of the farm (a name alone could match two)
  // the pens are read for a breach too (its own pen may be unnamed): the mini-map then shows the nearest one and the line tells how far the event was from it
  const isBreach = item.type === 'GEOFENCE_BREACH';
  const pens = useLoad(() => (place && (item.penName || isBreach) ? api.getGeofences() : Promise.resolve([])), navigation, item.id);
  const { fence, outInfo } = useMemo(() => {
    if (!place) return { fence: null, outInfo: null };
    const all = toMapFences(pens.data ?? [], (p) => p.name);
    const same = item.penName ? (pens.data ?? []).filter((p) => p.name === item.penName) : [];
    const named = same.length === 1 ? toMapFences(same, (p) => p.name)[0] ?? null : null;
    const info = isBreach ? outsideFrom({ lat: place.lat, lng: place.lng }, named ? [named] : all) : null;
    return { fence: named ?? (info ? all.find((f) => f.id === info.fenceId) ?? null : null), outInfo: info };
  }, [pens.data, place?.lat, place?.lng, item.penName, isBreach]);
  const mapStatus = item.severity === 'CRITICAL' ? 'danger' : item.severity === 'WARNING' ? 'warning' : 'ok';
  const ink = alertInk(item, { danger: colors.danger, warning: colors.warning, ink: colors.ink, ink2: colors.ink2 });
  const when = [fmt.ago(item.createdAt), fmt.time(item.createdAt)].filter(Boolean).join(' · ');

  return (
    <View style={{ flex: 1, paddingTop: topPad }}>
      <TopBar title={alertTitle(tr, item.type)} onBack={showBack ? () => navigation.goBack() : undefined} margin={margin} headingRef={heading} />
      <ScrollView contentContainerStyle={{ paddingBottom: 32, maxWidth: 640 }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', columnGap: 16, paddingHorizontal: margin, paddingVertical: 8 }}>
          <AlertMark item={item} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[typography.bodyL, { fontWeight: '500', color: ink }]}>{tr(alertStatusKey(item.status))}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8 }}>
              {item.isDemo && <DemoBadge />}
              <Text style={[typography.bodySm, typography.tabular, { color: colors.ink2, flexShrink: 1 }]}>{when}</Text>
            </View>
          </View>
        </View>

        {stale ? <Banner kind="neutral" text={tr('alerts.detail.stale')} /> : null}

        {place && !isBase ? (
          <View style={{ paddingHorizontal: margin, paddingTop: 8, rowGap: 8 }}>
            <MiniMap
              testID="alert-minimap"
              fence={fence}
              animals={[{ status: mapStatus, lat: place.lat, lng: place.lng }]}
              buttonLabel={tr('profile.onMap')}
              accessibilityLabel={tr('alerts.onMap.a11y')}
              onOpen={() => navigation.navigate('Main', { screen: 'Map', params: { screen: 'MapHome', params: item.animalId ? { focusAnimalId: item.animalId } : undefined } })}
            />
            {outInfo ? <Text testID="alert-outside" style={[typography.bodyL, { color: colors.ink, fontWeight: '500' }]}>{outsideLine(tr, outInfo)}</Text> : null}
            <Text style={[typography.bodySm, { color: colors.ink2 }]}>{tr('alerts.f.placeNote')}</Text>
          </View>
        ) : null}

        {error ? (
          <View accessibilityLiveRegion="polite" style={{ paddingTop: 8 }}>
            <Banner kind="danger" text={txt(error)} />
          </View>
        ) : null}

        {/* actions: a phone (the stack screen) gets two full-width buttons, the main one on top, equal heights whatever the label length; a wide pane one row */}
        {item.status !== 'RESOLVED' ? (
          <View style={showBack ? { rowGap: 8, paddingHorizontal: margin, paddingTop: 24, paddingBottom: 8 } : { flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 8, paddingHorizontal: margin, paddingTop: 24, paddingBottom: 8 }}>
            {item.status === 'ACTIVE' ? (
              <Button testID="alert-ack" block={showBack} style={showBack ? undefined : { flexGrow: 1, flexBasis: 160 }} label={tr('alerts.ack')} disabled={actionsOff} loading={busy} onPress={() => onStatus(item.id, 'ACKNOWLEDGED')} />
            ) : null}
            <Button testID="alert-close" variant="outlined" block={showBack} style={showBack ? undefined : { flexGrow: 1, flexBasis: 160 }} label={tr('alerts.close')} disabled={actionsOff} loading={busy && item.status !== 'ACTIVE'} onPress={() => onStatus(item.id, 'RESOLVED')} />
          </View>
        ) : null}

        <View style={{ paddingTop: 8 }}>
          {!isBase ? <LabelValueRow margin={margin} label={tr('alerts.f.animal')} value={item.animalName ?? sentence(tr('alerts.f.none'))} /> : null}
          {!isBase && item.penName ? <LabelValueRow margin={margin} divider label={tr('alerts.f.pen')} value={item.penName} /> : null}
          {isBase ? (
            <>
              {item.gatewayName ? <LabelValueRow margin={margin} divider label={tr('alerts.f.base')} value={item.gatewayName} /> : null}
              {item.gatewayLastSeenAt ? <LabelValueRow margin={margin} divider label={tr('alerts.f.baseSeen')} value={fmt.dateTime(item.gatewayLastSeenAt)} /> : null}
              {!item.gatewayName ? <Text style={[typography.bodySm, { color: colors.ink2, paddingHorizontal: margin, paddingTop: 16 }]}>{tr('alerts.f.baseNone')}</Text> : null}
              {text ? <Text style={[typography.body, { paddingHorizontal: margin, paddingTop: 16 }]}>{text}</Text> : null}
            </>
          ) : !place ? (
            <LabelValueRow margin={margin} divider label={tr('alerts.f.place')} value={tr('alerts.f.placeNone')} />
          ) : null}
          {item.gatewayName && !isBase ? <LabelValueRow margin={margin} divider label={tr('alerts.f.base')} value={item.gatewayName} /> : null}
        </View>

        {item.animalId ? (
          <View style={{ paddingTop: 8 }}>
            <ListRow single margin={margin} testID="alert-profile" trailing={<CaretRight size={20} color={colors.ink2} weight="regular" />} onPress={() => navigation.navigate('Profile', { animalId: item.animalId })}>
              <Text style={typography.bodyL}>{tr('profile.open')}</Text>
            </ListRow>
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
};

/**
 * The stack screen of an event (one pane: a phone, or a tablet narrower than 840). Opened from the list with the event itself in the
 * route (`item`) and `from: 'alerts'`: when the window grows to two panes it becomes the right pane of the list and the stack
 * closes. The actions here call the same PATCH as the list and show the server's answer; the list reads the records again when it is
 * back in front (it refreshes on focus), so it never keeps the old status.
 */
export const AlertDetailScreen: React.FC<{ route: any; navigation: any }> = ({ route, navigation }) => {
  const alertId: string = route?.params?.alertId;
  const fromList = route?.params?.from === 'alerts';
  const layout = useLayout();
  const two = layout.panes !== null;
  const { select } = useAlertSelection();
  const [item, setItem] = useState<AlertItem | null>(route?.params?.item ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Tx | null>(null);
  const inFlight = useRef(false);
  useEffect(() => {
    if (!enteringTwoPane(two, fromList, navigation.isFocused?.() ?? true)) return;
    select(alertId, false);
    navigation.popTo('Main', { screen: 'Alerts' }); // pops back to the existing Main: navigate() would push a second one
  }, [two, fromList, alertId]);
  const onStatus = async (id: string, status: 'ACKNOWLEDGED' | 'RESOLVED') => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      setItem(await api.setAlertStatus(id, status));
    } catch (e) {
      setError(alertPatchErrorTx(e));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  // no event in the route (a stale link): nothing to show, back to the list
  useEffect(() => {
    if (!item) navigation.goBack();
  }, [item]);
  if (!item) return null;
  return <AlertDetail item={item} stale={false} busy={busy} error={error} navigation={navigation} onStatus={onStatus} showBack />;
};
