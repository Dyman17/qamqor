import React, { useEffect, useMemo, useRef } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ScrollView } from 'react-native';
import { useTheme, Theme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { DemoBadge } from '../components';
import { alertDetail, alertTitle } from '../services/hw';
import { eventPlace } from '../services/alertView';
import { focusNode } from '../state/focusNode';
import { useTopPad } from '../state/useTopPad';
import { Fact } from './detailParts';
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
  focusHeading: boolean;
  onFocused: () => void;
}

const STATUS_KEYS = { ACTIVE: 'alerts.status.ACTIVE', ACKNOWLEDGED: 'alerts.status.ACKNOWLEDGED', RESOLVED: 'alerts.status.RESOLVED' } as const;
export const alertStatusKey = (s: string) => (Object.prototype.hasOwnProperty.call(STATUS_KEYS, s) ? STATUS_KEYS[s as keyof typeof STATUS_KEYS] : ('alerts.status.unknown' as const));

/** The selected event: time, kind, animal, paddock, the event's own place, status and the actions the card has. */
export const AlertDetail: React.FC<AlertDetailProps> = ({ item, stale, busy, error, navigation, onStatus, focusHeading, onFocused }) => {
  const t = useTheme();
  const { t: tr, tx: txt, fmt, lang } = useI18n();
  const { colors, spacing, typography } = t;
  const styles = useMemo(() => createStyles(t), [t]);
  const topPad = useTopPad();
  const heading = useRef<Text>(null);
  useEffect(() => {
    if (!focusHeading) return;
    focusNode(heading.current);
    onFocused();
  }, [item.id, focusHeading]);

  const place = eventPlace(item);
  const isBase = item.type === 'GATEWAY_OFFLINE' || item.type === 'GATEWAY_RESTORED';
  const critical = item.severity === 'CRITICAL';
  const text = alertDetail(tr, fmt, lang, item);
  const actionsOff = stale || busy;

  return (
    <ScrollView style={[styles.box, { paddingTop: topPad }]} contentContainerStyle={{ gap: spacing.md, paddingBottom: spacing.xl }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
        <Text ref={heading} accessibilityRole="header" style={[typography.title1, { flexShrink: 1, color: critical ? colors.signal : colors.ink }]}>{alertTitle(tr, item.type)}</Text>
        {item.isDemo && <DemoBadge />}
      </View>
      {stale && (
        <View accessibilityLiveRegion="polite" style={styles.note}>
          <Text style={[typography.caption, { color: colors.ink }]}>{tr('alerts.detail.stale')}</Text>
        </View>
      )}
      <View style={styles.card}>
        <Fact label={tr('alerts.f.time')}>{fmt.dateTime(item.createdAt)}</Fact>
        <Fact label={tr('alerts.f.kind')}>{alertTitle(tr, item.type)}</Fact>
        {!isBase && <Fact label={tr('alerts.f.animal')}>{item.animalName ?? tr('alerts.f.none')}</Fact>}
        {!isBase && <Fact label={tr('alerts.f.pen')}>{item.penName ?? tr('alerts.f.none')}</Fact>}
        <Fact label={tr('alerts.f.status')}>{tr(alertStatusKey(item.status))}</Fact>
        {isBase ? (
          // a base alert has no place of its own: it says what is known about the base, not an empty map
          <>
            {item.gatewayName ? <Fact label={tr('alerts.f.base')}>{item.gatewayName}</Fact> : null}
            {item.gatewayLastSeenAt ? <Fact label={tr('alerts.f.baseSeen')}>{fmt.dateTime(item.gatewayLastSeenAt)}</Fact> : null}
            {!item.gatewayName && <Text style={[typography.caption, { color: colors.ink2 }]}>{tr('alerts.f.baseNone')}</Text>}
            {!!text && <Text style={[typography.body, { color: colors.ink }]}>{text}</Text>}
          </>
        ) : (
          <Fact label={tr('alerts.f.place')} note={place ? tr('alerts.f.placeNote') : undefined}>
            {place ? fmt.coord(place.lat, place.lng) : tr('alerts.f.placeNone')}
          </Fact>
        )}
      </View>
      {error && (
        <Text accessibilityLiveRegion="polite" style={[typography.caption, { color: colors.signal }]}>{txt(error)}</Text>
      )}
      <View style={styles.actions}>
        {item.animalId && (
          <TouchableOpacity testID="alert-profile" style={styles.btnSecondary} accessibilityRole="button" onPress={() => navigation.navigate('Profile', { animalId: item.animalId })}>
            <Text style={styles.btnText}>{tr('common.profile')}</Text>
          </TouchableOpacity>
        )}
        {item.status === 'ACTIVE' && (
          <TouchableOpacity testID="alert-ack" style={[styles.btnSecondary, actionsOff && styles.off]} disabled={actionsOff} accessibilityRole="button" accessibilityState={{ disabled: actionsOff, busy }} onPress={() => onStatus(item.id, 'ACKNOWLEDGED')}>
            <Text style={styles.btnText}>{tr('alerts.ack')}</Text>
          </TouchableOpacity>
        )}
        {item.status !== 'RESOLVED' && (
          <TouchableOpacity testID="alert-close" style={[styles.btnPrimary, actionsOff && styles.off]} disabled={actionsOff} accessibilityRole="button" accessibilityState={{ disabled: actionsOff, busy }} onPress={() => onStatus(item.id, 'RESOLVED')}>
            <Text style={styles.btnPrimaryText}>{tr('alerts.close')}</Text>
          </TouchableOpacity>
        )}
      </View>
    </ScrollView>
  );
};

const createStyles = ({ colors, spacing, radius, typography, sizes }: Theme) => {
  const touchMin = Math.max(48, sizes.touch);
  return StyleSheet.create({
    box: { flex: 1, paddingHorizontal: spacing.lg },
    card: { backgroundColor: colors.surface1, borderRadius: radius.lg, padding: spacing.lg, borderWidth: 1, borderColor: colors.borderSubtle, gap: spacing.xs },
    note: { backgroundColor: colors.surface2, borderRadius: radius.md, padding: spacing.md, borderWidth: 1, borderColor: colors.borderSubtle },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    off: { opacity: 0.6 },
    btnSecondary: { minHeight: touchMin, justifyContent: 'center', paddingHorizontal: spacing.md, backgroundColor: colors.surface2, borderRadius: radius.sm },
    btnPrimary: { minHeight: touchMin, justifyContent: 'center', paddingHorizontal: spacing.md, backgroundColor: colors.primary, borderRadius: radius.sm },
    btnText: { ...typography.caption, color: colors.ink },
    btnPrimaryText: { ...typography.caption, color: colors.onPrimary, fontWeight: '700' },
  });
};
