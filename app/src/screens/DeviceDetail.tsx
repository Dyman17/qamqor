import React, { useEffect, useMemo, useRef } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ScrollView } from 'react-native';
import { useTheme, Theme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { api } from '../services/api';
import { useLoad } from '../state/useLoad';
import { useSession } from '../state/session';
import { StateBox, connLabel, DemoBadge } from '../components';
import { backhaulLabel, gatewayLinkLabel } from '../services/hw';
import { confirmationOf, parseDeviceKey, voltageMv, type Confirmation } from '../services/deviceView';
import { focusNode } from '../state/focusNode';
import { useTopPad } from '../state/useTopPad';
import { useCollarSelection } from '../state/collarSelection';
import { enteringTwoPane } from '../navigation/herdPane';
import { useLayout } from '../navigation/useLayout';
import { ArrowLeft } from 'phosphor-react-native/lib/module/icons/ArrowLeft';
import { Fact } from './detailParts';
import type { Animal, Collar, Gateway } from '../types';

const SYNC_KEYS: Record<Confirmation, 'collars.sync.unknown' | 'collars.sync.noFence' | 'collars.sync.notPrepared' | 'collars.sync.pending' | 'collars.sync.synced' | 'collars.sync.removalPending' | 'collars.sync.rejected'> = {
  unknown: 'collars.sync.unknown', noFence: 'collars.sync.noFence', notPrepared: 'collars.sync.notPrepared', pending: 'collars.sync.pending',
  synced: 'collars.sync.synced', removalPending: 'collars.sync.removalPending', rejected: 'collars.sync.rejected',
};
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

/** The detail of a collar or a base: shared by the stack screen (one pane) and the right pane (two panes). */
export const DeviceDetail: React.FC<DeviceDetailProps> = ({ deviceKey, collars, gateways, navigation, showBack, focusHeading, onFocused }) => {
  const t = useTheme();
  const { t: tr, fmt } = useI18n();
  const { colors, spacing, typography, fs } = t;
  const styles = useMemo(() => createStyles(t), [t]);
  const topPad = useTopPad();
  const { user, farmId } = useSession();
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

  const back = showBack ? (
    <TouchableOpacity testID="device-back" style={styles.backButton} onPress={() => navigation.goBack()} accessibilityRole="button">
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
        <ArrowLeft color={colors.primary} size={fs(18)} weight="regular" />
        <Text style={styles.backText}>{tr('common.back')}</Text>
      </View>
    </TouchableOpacity>
  ) : null;

  if (!collar && !gateway) {
    // never a half-filled card: loading, a failed read and "not there" are told apart
    return (
      <ScrollView style={[styles.box, { paddingTop: topPad }]} key={`${user?.id ?? ''}|${farmId ?? ''}|${deviceKey}`}>
        {back}
        <StateBox loading={collars.loading && !collars.data} error={collars.error} onRetry={collars.reload} />
        {!collars.loading && !collars.error && <Text accessibilityLiveRegion="polite" style={[typography.body, { color: colors.ink2 }]}>{tr('collars.detail.gone')}</Text>}
      </ScrollView>
    );
  }

  const when = (iso: string | null | undefined) => (iso ? `${fmt.dateTime(iso)} · ${fmt.ago(iso)}` : tr('collars.f.none'));

  if (collar) {
    const animal: Animal | undefined = collar.animalId ? animals.data?.find((a) => a.id === collar.animalId) : undefined;
    const position = !collar.animalId
      ? tr('collars.f.lastPositionUnbound')
      : !animals.data
        ? tr('collars.f.none')
        : !animal || animal.lat == null || animal.lng == null
          ? tr('collars.f.lastPositionNone')
          : when(animal.lastSeenAt);
    const mv = voltageMv(collar.batteryMv);
    const conf = confirmationOf(collar.geofenceSync);
    const confText = conf === 'synced' && collar.geofenceSync?.appliedAt ? `${tr(SYNC_KEYS[conf])}. ${tr('collars.f.appliedAt', { when: fmt.dateTime(collar.geofenceSync.appliedAt) })}` : tr(SYNC_KEYS[conf]);
    return (
      <ScrollView style={[styles.box, { paddingTop: topPad }]} contentContainerStyle={{ gap: spacing.md, paddingBottom: spacing.xl }}>
        {back}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
          <Text ref={heading} accessibilityRole="header" style={[typography.title1, typography.tabular, { flexShrink: 1 }]}>{collar.code ?? collar.deviceId}</Text>
          {collar.isDemo && <DemoBadge />}
        </View>
        <View style={styles.card} testID="device-card">
          <Fact label={tr('collars.f.connection')}>{`${connLabel(tr, collar.status)}${collar.signalRssi != null ? ` · ${tr('collars.f.signal')} ${tr('gw.rssi', { n: collar.signalRssi })}` : ''}`}</Fact>
          <Fact label={tr('collars.f.lastPacket')}>{when(collar.lastSeenAt)}</Fact>
          <Fact label={tr('collars.f.lastPosition')}>{position}</Fact>
          <Fact label={tr('collars.f.voltage')}>{mv != null ? tr('collars.f.mv', { n: mv }) : tr('collars.f.voltageNone')}</Fact>
          <Fact label={tr('collars.f.confirmation')}>{confText}</Fact>
          <Fact label={tr('collars.f.binding')}>{collar.animalName ?? tr('common.unbound')}</Fact>
          {collar.transport ? <Fact label={tr('collars.f.transport')}>{tr(TRANSPORT_KEYS[collar.transport])}</Fact> : null}
          {collar.expectedIntervalSec ? <Fact label={tr('collars.f.interval')}>{tr('collars.f.sec', { n: collar.expectedIntervalSec })}</Fact> : null}
          <Fact label={tr('collars.f.firmware')}>{collar.firmwareVersion ?? tr('collars.f.none')}</Fact>
          <Fact label={tr('collars.f.mode')}>{tr(MODE_KEYS[collar.controlMode] ?? 'collars.mode.AUTO')}</Fact>
        </View>
        {collar.animalId && (
          <View style={styles.actions}>
            <TouchableOpacity testID="device-profile" style={styles.btn} accessibilityRole="button" onPress={() => navigation.navigate('Profile', { animalId: collar.animalId })}>
              <Text style={styles.btnText}>{tr('common.profile')}</Text>
            </TouchableOpacity>
          </View>
        )}
      </ScrollView>
    );
  }

  const g = gateway as Gateway;
  const hasPlace = typeof g.lat === 'number' && typeof g.lng === 'number' && Number.isFinite(g.lat) && Number.isFinite(g.lng);
  return (
    <ScrollView style={[styles.box, { paddingTop: topPad }]} contentContainerStyle={{ gap: spacing.md, paddingBottom: spacing.xl }}>
      {back}
      <Text ref={heading} accessibilityRole="header" style={[typography.title1, { flexShrink: 1 }]}>{g.name}</Text>
      <View style={styles.card} testID="device-card">
        <Fact label={tr('gw.f.link')}>{gatewayLinkLabel(tr, g.linkStatus)}</Fact>
        <Fact label={tr('gw.f.lastHeartbeat')}>{g.lastHeartbeatAt ? when(g.lastHeartbeatAt) : tr('gw.never')}</Fact>
        <Fact label={tr('gw.f.channel')}>{`${backhaulLabel(tr, g.backhaul)}${g.backhaulRssi != null ? ` ${tr('gw.rssi', { n: g.backhaulRssi })}` : ''}`}</Fact>
        <Fact label={tr('gw.f.queue')}>{g.queueDepth != null ? fmt.num(g.queueDepth) : tr('collars.f.none')}</Fact>
        <Fact label={tr('gw.f.firmware')}>{g.firmwareVersion ?? tr('collars.f.none')}</Fact>
        <Fact label={tr('gw.f.place')}>{hasPlace ? fmt.coord(g.lat as number, g.lng as number) : tr('gw.f.placeNone')}</Fact>
        <Fact label={tr('gw.f.heard')}>
          {g.collarsHeard.length === 0 ? (
            <Text style={[typography.body, { color: colors.ink }]}>{tr('gw.f.heardNone')}</Text>
          ) : (
            <View style={{ gap: spacing.xs }}>
              {g.collarsHeard.map((h) => (
                <Text key={h.deviceId} style={[typography.body, { color: colors.ink }]}>{tr('gw.f.heardRow', { code: h.code, animal: h.animalName ? ` · ${h.animalName}` : '', when: fmt.ago(h.lastHeardAt) })}</Text>
              ))}
            </View>
          )}
        </Fact>
        {g.linkStatus === 'OFFLINE' && <Text style={[typography.caption, { color: colors.ink }]}>{tr('gw.offlineNote')}</Text>}
      </View>
    </ScrollView>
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

const createStyles = ({ colors, spacing, radius, typography, sizes }: Theme) =>
  StyleSheet.create({
    box: { flex: 1, backgroundColor: colors.surface0, paddingHorizontal: spacing.lg },
    backButton: { marginBottom: spacing.md, minHeight: sizes.touch, minWidth: sizes.touch, justifyContent: 'center' },
    backText: { ...typography.body, color: colors.primary },
    card: { backgroundColor: colors.surface1, borderRadius: radius.lg, padding: spacing.lg, borderWidth: 1, borderColor: colors.borderSubtle, gap: spacing.xs },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    btn: { minHeight: Math.max(48, sizes.touch), justifyContent: 'center', paddingHorizontal: spacing.md, backgroundColor: colors.surface2, borderRadius: radius.sm },
    btnText: { ...typography.caption, color: colors.ink },
  });
