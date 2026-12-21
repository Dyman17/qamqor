import React, { useEffect, useRef } from 'react';
import { View, Text, ScrollView } from 'react-native';
import { LinkBreak } from 'phosphor-react-native/lib/module/icons/LinkBreak';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { useSession } from '../state/session';
import { serverNow } from '../services/serverClock';
import { api } from '../services/api';
import { useLoad } from '../state/useLoad';
import { connLabel, DemoBadge, StatusMark } from '../components';
import { backhaulLabel, gatewayLinkLabel } from '../services/hw';
import { batteryReading, parseDeviceKey, protectionWeakNote } from '../services/deviceView';
import { focusNode } from '../state/focusNode';
import { useTopPad } from '../state/useTopPad';
import { useCollarSelection } from '../state/collarSelection';
import { enteringTwoPane } from '../navigation/herdPane';
import { useLayout } from '../navigation/useLayout';
import { columnStyle } from '../navigation/layout';
import { sentence } from '../i18n/sentence';
import { deliveryOf } from '../services/delivery';
import { DeliveryGlyph, useDeliveryInk } from './DeliveryMark';
import { deliveryText, deliveryUntil, deliveryWord } from '../services/deliveryText';
import { Banner, Button, EmptyState, LabelValueRow, Skeleton, TopBar } from '../ui';
import type { Animal, Collar, Gateway } from '../types';

const TRANSPORT_KEYS = { WIFI: 'collars.tr.WIFI', LORA: 'collars.tr.LORA', CELL: 'collars.tr.CELL' } as const;
const MODE_KEYS = { AUTO: 'collars.mode.AUTO', MANUAL: 'collars.mode.MANUAL', GPS_MANUAL: 'collars.mode.GPS_MANUAL' } as const;

export interface DeviceDetailProps {
  deviceKey: string;
  collars: { data: Collar[] | null; loading: boolean; error: string | null; reload: () => void };
  gateways: { data: Gateway[] | null };
  navigation: any;
  /** the stack screen has a Back button; the right pane does not */
  showBack: boolean;
  focusHeading?: boolean;
  onFocused?: () => void;
}

/** The detail of a collar or a base (system.md 8 "Ошейники и базы"): the state in words, then "label: value" rows. Shared by the stack screen
 *  (one pane) and the right pane (two panes). */
export const DeviceDetail: React.FC<DeviceDetailProps> = ({ deviceKey, collars, gateways, navigation, showBack, focusHeading, onFocused }) => {
  const { colors, typography } = useTheme();
  const { t: tr, fmt } = useI18n();
  const { dataMode } = useSession();
  const demo = dataMode === 'MANUAL' || dataMode === 'AUTO'; // the control mode is a demo matter: a real farm does not show it
  const topPad = useTopPad(0);
  const deliveryInk = useDeliveryInk();
  const p = parseDeviceKey(deviceKey);
  // the position time is the ANIMAL's, kept apart from the collar's own last packet
  const animals = useLoad(() => api.getAnimals(), navigation);
  const heading = useRef<Text>(null);
  const collar = p?.kind === 'collar' ? collars.data?.find((c) => c.deviceId === p.id) ?? null : null;
  const gateway = p?.kind === 'gateway' ? gateways.data?.find((g) => g.id === p.id) ?? null : null;
  const shown = collar ? collar.deviceId : gateway ? gateway.id : null;
  useEffect(() => {
    if (!shown || !focusHeading) return;
    focusNode(heading.current);
    onFocused?.();
  }, [shown, focusHeading]);

  const margin = showBack ? 16 : 24;
  const bar = (title: string) => <TopBar title={title} onBack={showBack ? () => navigation.goBack() : undefined} backTestID="device-back" margin={margin} headingRef={heading} />;

  if (!collar && !gateway) {
    // never a half-filled screen: loading, a failed read and "not there" are told apart
    return (
      <View style={{ flex: 1, backgroundColor: colors.surface0, paddingTop: topPad }}>
        {bar(tr('nav.collars'))}
        {collars.loading && !collars.data ? <Skeleton rows={3} margin={margin} label={tr('count.loading')} /> : null}
        {collars.error ? <Banner kind="danger" text={collars.error} actionLabel={tr('common.retry')} onAction={collars.reload} /> : null}
        {!collars.loading && !collars.error ? <EmptyState icon={LinkBreak} margin={margin} title={tr('collars.detail.gone')} /> : null}
      </View>
    );
  }

  const when = (iso: string | null | undefined) => (iso ? `${fmt.dateTime(iso)} · ${fmt.ago(iso)}` : tr('collars.f.none'));
  const head = (mark: React.ReactNode, word: string, sub: string, ink: string, demo?: boolean) => (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', columnGap: 16, paddingHorizontal: margin, paddingVertical: 8 }}>
      {mark}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[typography.bodyL, { fontWeight: '500', color: ink }]}>{word}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8 }}>
          {demo ? <DemoBadge /> : null}
          <Text style={[typography.bodySm, typography.tabular, { color: colors.ink2, flexShrink: 1 }]}>{sub}</Text>
        </View>
      </View>
    </View>
  );

  if (collar) {
    const animal: Animal | undefined = collar.animalId ? animals.data?.find((a) => a.id === collar.animalId) : undefined;
    const position = !collar.animalId
      ? tr('collars.f.lastPositionUnbound')
      : !animals.data
        ? sentence(tr('collars.f.none'))
        : !animal || animal.lat == null || animal.lng == null
          ? tr('collars.f.lastPositionNone')
          : when(animal.lastSeenAt);
    // volts WITH the time of the sample, never a percentage; no sample = no row
    const bat = batteryReading(collar.battery);
    const weak = protectionWeakNote(collar);
    const nowMs = serverNow();
    const dInfo = deliveryOf(collar.geofenceSync, collar.status, collar.lastSeenAt, nowMs);
    const dUntil = deliveryUntil(tr, fmt, dInfo);
    const dInk = deliveryInk(dInfo);
    const confNode = (
      <View testID="device-fence" accessible accessibilityLabel={`${tr('fence.row')}: ${deliveryWord(tr, dInfo)}. ${deliveryText(tr, fmt, dInfo, nowMs)}${dUntil ? `. ${dUntil}` : ''}`} style={{ marginLeft: margin, paddingRight: margin, paddingVertical: 16, rowGap: 4, borderTopWidth: 1, borderTopColor: colors.borderSubtle }}>
        <Text style={[typography.bodySm, { color: colors.ink2 }]}>{tr('fence.row')}</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', columnGap: 8 }}>
          <DeliveryGlyph info={dInfo} />
          <Text style={[typography.bodyL, { fontWeight: '500', color: dInk.word, flexShrink: 1 }]}>{deliveryWord(tr, dInfo)}</Text>
        </View>
        <Text style={[typography.body, { color: colors.ink }]}>{deliveryText(tr, fmt, dInfo, nowMs)}</Text>
        {dUntil ? <Text style={[typography.bodySm, { color: colors.ink2 }]}>{dUntil}</Text> : null}
      </View>
    );
    const rows: Array<{ label: string; value: string; node?: React.ReactNode }> = [
      { label: tr('collars.f.binding'), value: collar.animalName ? `${collar.animalName}${animal ? `\n${tr('herd.rowTag', { tag: animal.tag })}` : ''}` : tr('common.unbound') },
      ...(collar.transport ? [{ label: tr('collars.f.transport'), value: tr(TRANSPORT_KEYS[collar.transport]) }] : []),
      ...(collar.signalRssi != null ? [{ label: tr('collars.f.signal'), value: tr('gw.rssi', { n: collar.signalRssi }) }] : []),
      { label: tr('fence.row'), value: '', node: confNode },
      { label: tr('collars.f.lastPosition'), value: sentence(position) },
      ...(bat ? [{ label: tr('collars.f.voltage'), value: tr('collars.f.volts', { v: fmt.num(Math.round(bat.volts * 100) / 100), when: fmt.dateTime(bat.measuredAt) }) }] : []),
      ...(collar.expectedIntervalSec ? [{ label: tr('collars.f.interval'), value: tr('collars.f.sec', { n: collar.expectedIntervalSec }) }] : []),
      { label: tr('collars.f.firmware'), value: collar.firmwareVersion ?? sentence(tr('collars.f.none')) },
      ...(demo ? [{ label: tr('collars.f.mode'), value: tr(MODE_KEYS[collar.controlMode] ?? 'collars.mode.AUTO') }] : []),
    ];
    const mark = collar.status === 'UNASSIGNED' ? <LinkBreak size={24} color={colors.ink2} weight="regular" /> : <StatusMark status={collar.status === 'ONLINE' ? 'ok' : 'offline'} />;
    return (
      <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={[{ paddingTop: topPad, paddingBottom: 64 }, columnStyle('list')]}>
          {bar(collar.code ?? collar.deviceId)}
          {head(mark, connLabel(tr, collar.status), tr('collars.lastPacketLine', { when: when(collar.lastSeenAt) }), collar.status === 'OFFLINE' ? colors.offline : colors.ink, collar.isDemo)}
          {weak ? <Banner testID="device-protection-weak" kind="warning" text={weak.since ? tr('collars.protectionWeakSince', { when: fmt.dateTime(weak.since) }) : tr('collars.protectionWeak')} /> : null}
          <View testID="device-card" style={{ paddingTop: 8 }}>
            {rows.map((r, i) => (r.node ? <React.Fragment key={r.label}>{r.node}</React.Fragment> : <LabelValueRow key={r.label} margin={margin} divider={i > 0} label={r.label} value={r.value} />))}
          </View>
          {collar.animalId ? (
            <View style={{ paddingHorizontal: margin - 14, paddingTop: 24 }}>
              <Button testID="device-profile" variant="text" label={tr('profile.open')} onPress={() => navigation.navigate('Profile', { animalId: collar.animalId })} />
            </View>
          ) : null}
        </ScrollView>
      </View>
    );
  }

  const g = gateway as Gateway;
  const online = g.linkStatus === 'ONLINE';
  const hasPlace = typeof g.lat === 'number' && typeof g.lng === 'number' && Number.isFinite(g.lat) && Number.isFinite(g.lng);
  const heard = g.collarsHeard.length === 0 ? tr('gw.f.heardNone') : g.collarsHeard.map((h) => tr('gw.f.heardRow', { code: h.code, animal: h.animalName ? ` · ${h.animalName}` : '', when: fmt.ago(h.lastHeardAt) })).join('\n');
  const rows: Array<{ label: string; value: string }> = [
    { label: tr('gw.f.channel'), value: `${backhaulLabel(tr, g.backhaul)}${g.backhaulRssi != null ? ` ${tr('gw.rssi', { n: g.backhaulRssi })}` : ''}` },
    { label: tr('gw.f.queue'), value: g.queueDepth != null ? fmt.num(g.queueDepth) : sentence(tr('collars.f.none')) },
    { label: tr('gw.f.firmware'), value: g.firmwareVersion ?? sentence(tr('collars.f.none')) },
    { label: tr('gw.f.place'), value: hasPlace ? fmt.coord(g.lat as number, g.lng as number) : tr('gw.f.placeNone') },
    { label: tr('gw.f.heard'), value: heard },
  ];
  return (
    <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={[{ paddingTop: topPad, paddingBottom: 64 }, columnStyle('list')]}>
        {bar(g.name)}
        {head(<StatusMark status={online ? 'ok' : 'offline'} />, gatewayLinkLabel(tr, g.linkStatus), `${tr('gw.f.lastHeartbeat')}: ${g.lastHeartbeatAt ? when(g.lastHeartbeatAt) : tr('gw.never')}`, online ? colors.ink : colors.offline)}
        {g.linkStatus === 'OFFLINE' ? <Banner kind="neutral" text={tr('gw.offlineNote')} /> : null}
        <View testID="device-card" style={{ paddingTop: 8 }}>
          {rows.map((r, i) => (
            <LabelValueRow key={r.label} margin={margin} divider={i > 0} label={r.label} value={r.value} />
          ))}
        </View>
      </ScrollView>
    </View>
  );
};

/** The stack screen of one device (one pane). Opened from the list it carries `from: 'collars'`: when the window grows to two panes it
 *  becomes the right pane (same device) and the stack closes. It reads its own data, keyed by account + farm. */
export const DeviceDetailScreen: React.FC<{ route: any; navigation: any }> = ({ route, navigation }) => {
  const deviceKey: string = route?.params?.deviceKey;
  const fromList = route?.params?.from === 'collars';
  const layout = useLayout();
  const two = layout.panes !== null;
  const { select } = useCollarSelection();
  const collars = useLoad(() => api.getCollars(), navigation);
  const gateways = useLoad(() => api.getGateways().catch(() => null), navigation);
  useEffect(() => {
    if (!enteringTwoPane(two, fromList, navigation.isFocused?.() ?? true)) return;
    select(deviceKey, false);
    navigation.popTo('Main', { screen: 'Collars' }); // pops back to the existing Main: navigate() would push a second one
  }, [two, fromList, deviceKey]);
  return <DeviceDetail deviceKey={deviceKey} collars={collars} gateways={gateways} navigation={navigation} showBack />;
};
