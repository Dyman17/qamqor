import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet, FlatList, TouchableOpacity, TextInput, ActivityIndicator } from 'react-native';
import { useTheme, Theme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { api, COLLAR_CODE_RE } from '../services/api';
import { errorTx } from '../services/errors';
import { tx } from '../i18n/translate';
import type { Tx } from '../i18n/types';
import { useLoad } from '../state/useLoad';
import { countKind, countNote, countText } from '../state/countState';
import { useSession } from '../state/session';
import { StateBox, connLabel, DemoBadge } from '../components';
import { backhaulLabel, gatewayLinkLabel } from '../services/hw';
import type { Gateway } from '../types';
import { useTopPad } from '../state/useTopPad';
import { columnStyle, mainButtonStyle } from '../navigation/layout';

export const CollarsScreen: React.FC<{ navigation: any }> = ({ navigation }) => {
  const t = useTheme();
  const { t: tr, tx: txt, fmt } = useI18n();
  const { colors, spacing, typography, radius, sizes, hit } = t;
  const styles = useMemo(() => createStyles(t), [t]);
  const topPad = useTopPad();
  const { isOwner } = useSession();
  const collars = useLoad(() => api.getCollars(), navigation);
  // read-only status of the bases; null on an old server (no /gateways) or on a failed read: the section is simply absent
  const gateways = useLoad(() => api.getGateways().catch(() => null), navigation);
  const [adding, setAdding] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<Tx | null>(null);
  const [notice, setNotice] = useState<Tx | null>(null);

  const onCode = (v: string) => {
    setCode(v.replace(/[^0-9]/g, '').slice(0, 8));
    setFormError(null);
  };

  const submit = async () => {
    if (!COLLAR_CODE_RE.test(code)) return setFormError(tx('collars.err.code'));
    setBusy(true);
    setFormError(null);
    try {
      const res = await api.registerCollarByCode(code);
      void res;
      setNotice(tx('collars.added', { code }));
      setCode('');
      setAdding(false);
      collars.reload();
    } catch (e) {
      setFormError(errorTx(e, 'collarCode'));
    } finally {
      setBusy(false);
    }
  };

  const items = collars.data ?? [];
  const collarKind = countKind(collars);
  const collarNote = countNote(collarKind);

  return (
    <View style={[styles.container, { paddingTop: topPad }]}>
      <View style={styles.headerRow}>
        <Text accessibilityRole="header" style={typography.title1}>{tr('collars.title', { n: countText(collarKind, items.length) })}{collarNote ? ` · ${tr(collarNote)}` : ''}</Text>
        {isOwner && (
          <TouchableOpacity style={styles.btnAdd} onPress={() => setAdding(!adding)} accessibilityRole="button">
            <Text style={styles.btnAddText}>{adding ? tr('common.cancel') : tr('collars.add')}</Text>
          </TouchableOpacity>
        )}
      </View>

      {adding && (
        <View style={styles.addBox}>
          <Text style={typography.caption}>{tr('collars.codeHint')}</Text>
          <TextInput
            style={styles.codeInput}
            value={code}
            onChangeText={onCode}
            keyboardType="number-pad"
            maxLength={8}
            placeholder="00000000"
            placeholderTextColor={colors.ink3}
            accessibilityLabel={tr('collars.code.a11y')}
          />
          {formError && <Text style={[typography.caption, { color: colors.signal }]}>{txt(formError)}</Text>}
          <TouchableOpacity
            style={[styles.btnSubmit, !COLLAR_CODE_RE.test(code) && { opacity: 0.5 }]}
            onPress={submit}
            disabled={busy || !COLLAR_CODE_RE.test(code)}
            accessibilityRole="button"
          >
            {busy ? <ActivityIndicator color={colors.onPrimary} /> : <Text style={styles.btnSubmitText}>{tr('collars.addSubmit')}</Text>}
          </TouchableOpacity>
        </View>
      )}

      {notice && <Text style={[typography.caption, { color: colors.ok, marginBottom: spacing.sm }]}>{txt(notice)}</Text>}

      <StateBox
        loading={collars.loading && !collars.data}
        error={collars.error}
        empty={!collars.loading && !collars.error && items.length === 0 ? tr('collars.empty') : null}
        onRetry={collars.reload}
      />

      <FlatList
        data={items}
        keyExtractor={(item) => item.deviceId}
        ListHeaderComponent={gateways.data ? <GatewaySection list={gateways.data} isOwner={isOwner} /> : null}
        refreshing={collars.loading && !!collars.data}
        onRefresh={collars.reload}
        renderItem={({ item }) => (
          <View style={styles.row}>
            <View style={{ flex: 1 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
                <Text style={[typography.bodyL, typography.tabular]}>{item.code ?? item.deviceId}</Text>
                {item.isDemo && <DemoBadge />}
                <View style={[styles.badge, item.status === 'ONLINE' ? styles.badgeOk : item.status === 'UNASSIGNED' ? styles.badgeFree : styles.badgeOff]}>
                  <Text style={styles.badgeText}>{connLabel(tr, item.status)}</Text>
                </View>
              </View>
              <Text style={styles.subText}>
                {item.animalName ?? tr('common.unbound')} · {fmt.ago(item.lastSeenAt)}
              </Text>
            </View>

            {item.animalId && (
              <TouchableOpacity
                style={styles.btnAction}
               
                onPress={() => navigation.navigate('Profile', { animalId: item.animalId })}
              >
                <Text style={styles.btnActionText}>{tr('common.profile')}</Text>
              </TouchableOpacity>
            )}
          </View>
        )}
      />
    </View>
  );
};

const GatewaySection: React.FC<{ list: Gateway[]; isOwner: boolean }> = ({ list, isOwner }) => {
  const t = useTheme();
  const { t: tr, fmt } = useI18n();
  const { colors, spacing, typography, radius } = t;
  const live = list.filter((g) => g.status !== 'REVOKED');
  if (!live.length) return null;
  return (
    <View style={{ marginBottom: spacing.lg, gap: spacing.sm }} accessibilityLabel={tr('gw.a11y')}>
      <Text style={typography.bodyL}>{tr('gw.title', { n: live.length })}</Text>
      {live.map((g) => (
        <View key={g.id} style={{ backgroundColor: colors.surface1, borderRadius: radius.md, padding: spacing.md, borderWidth: 1, borderColor: colors.borderSubtle, gap: spacing.xs }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
            <Text style={[typography.bodyL, { flexShrink: 1 }]}>{g.name}</Text>
            <View style={{ backgroundColor: g.linkStatus === 'ONLINE' ? colors.surface2 : colors.surface0, borderRadius: radius.pill, paddingHorizontal: spacing.sm, paddingVertical: 2, borderWidth: g.linkStatus === 'ONLINE' ? 0 : 1, borderColor: colors.signal }}>
              <Text style={[typography.caption, { fontWeight: '700', color: g.linkStatus === 'OFFLINE' ? colors.signal : colors.ink }]}>{gatewayLinkLabel(tr, g.linkStatus)}</Text>
            </View>
          </View>
          <Text style={[typography.caption, { color: colors.ink2 }]}>
            {tr('gw.summary', {
              last: g.lastHeartbeatAt ? fmt.ago(g.lastHeartbeatAt) : tr('gw.never'),
              channel: `${backhaulLabel(tr, g.backhaul)}${g.backhaulRssi != null ? ` ${tr('gw.rssi', { n: g.backhaulRssi })}` : ''}`,
              queue: g.queueDepth != null ? fmt.num(g.queueDepth) : '—',
              heard: g.collarsHeard.length,
            })}
          </Text>
          {g.linkStatus === 'OFFLINE' && (
            <Text style={[typography.caption, { color: colors.ink }]}>{tr('gw.offlineNote')}</Text>
          )}
          {g.unknownHeard.length > 0 && (
            <Text style={[typography.caption, { color: colors.ink2 }]}>
              {tr(isOwner ? 'gw.unknownOwner' : 'gw.unknownWorker', { codes: g.unknownHeard.map((u) => u.code).join(', ') })}
            </Text>
          )}
        </View>
      ))}
    </View>
  );
};

const createStyles = ({ colors, spacing, radius, typography, sizes, sz, fs, lh, hairline, scale }: Theme) =>
  StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.surface0,
    ...columnStyle('list'),
    paddingHorizontal: spacing.lg,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.lg,
  },
  btnAdd: {
    backgroundColor: colors.primary,
    minHeight: sizes.touch, minWidth: sizes.touch,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
  },
  btnAddText: {
    ...typography.caption,
    color: colors.onPrimary,
    fontWeight: '700',
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: colors.surface1,
    borderRadius: radius.md,
    padding: spacing.md,
    marginBottom: spacing.sm,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  badge: {
    paddingHorizontal: spacing.sm,
    paddingVertical: sz(2),
    borderRadius: radius.pill,
  },
  badgeOk: {
    backgroundColor: colors.surface2,
  },
  badgeFree: {
    backgroundColor: colors.surface1,
  },
  badgeOff: {
    backgroundColor: colors.surface0,
  },
  badgeText: {
    ...typography.caption,
    fontSize: fs(11),
    fontWeight: '700',
    color: colors.ink,
  },
  addBox: { ...columnStyle('form'), alignSelf: 'flex-start', backgroundColor: colors.surface1, borderRadius: radius.md, padding: spacing.md, gap: spacing.sm, marginBottom: spacing.md, borderWidth: 1, borderColor: colors.borderSubtle },
  codeInput: { backgroundColor: colors.surface0, borderRadius: radius.md, minHeight: sizes.touch, minWidth: sizes.touch, paddingHorizontal: spacing.md, borderWidth: 1, borderColor: colors.borderSubtle, ...typography.bodyL, color: colors.ink, letterSpacing: sz(3) },
  btnSubmit: { ...mainButtonStyle(scale.w), backgroundColor: colors.primary, minHeight: sizes.btn, minWidth: sizes.touch, borderRadius: radius.btn, alignItems: 'center', justifyContent: 'center' },
  btnSubmitText: { ...typography.bodyL, color: colors.onPrimary },
  subText: {
    ...typography.caption,
    color: colors.ink2,
    marginTop: spacing.xs,
  },
  btnAction: {
    backgroundColor: colors.surface2,
    minHeight: sizes.touch, minWidth: sizes.touch,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radius.sm,
  },
  btnActionText: {
    ...typography.caption,
    color: colors.ink,
  },
});

