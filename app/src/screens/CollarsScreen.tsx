import React, { useEffect, useMemo, useRef, useState } from 'react';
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
import { KeyboardShell, FormScroll, FormInput } from '../keyboard';
import { ListDetail } from '../navigation/ListDetail';
import { useLayout } from '../navigation/useLayout';
import { useCollarSelection } from '../state/collarSelection';
import { leavingTwoPane } from '../navigation/herdPane';
import { listBack } from '../navigation/backLevels';
import { useHardwareBack } from '../state/useHardwareBack';
import { cleanCode, collarKey, deviceGone, gatewayKey } from '../services/deviceView';
import { DeviceDetail } from './DeviceDetail';

export const CollarsScreen: React.FC<{ navigation: any }> = ({ navigation }) => {
  const t = useTheme();
  const { t: tr, tx: txt, fmt } = useI18n();
  const { colors, spacing, typography, radius, sizes, hit } = t;
  const styles = useMemo(() => createStyles(t), [t]);
  const topPad = useTopPad();
  const { isOwner, user, farmId } = useSession();
  const layout = useLayout();
  const two = layout.panes !== null;
  const sel = useCollarSelection();
  const collars = useLoad(() => api.getCollars(), navigation);
  // read-only status of the bases; null on an old server (no /gateways) or on a failed read: the section is simply absent
  // a failed read is NOT "no bases" (getGateways answers null itself for an old server)
  const gateways = useLoad(() => api.getGateways(), navigation);
  const [adding, setAdding] = useState(false);
  // the typed code lives in the screen, above the layout switch: crossing 839 <-> 840 keeps it, with its leading zero (a string, never a number)
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<Tx | null>(null);
  const [notice, setNotice] = useState<Tx | null>(null);

  const onCode = (v: string) => {
    setCode(cleanCode(v));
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

  // the form and the selected device belong to this account + farm
  useEffect(() => {
    setAdding(false);
    setCode('');
    setFormError(null);
    setNotice(null);
  }, [user?.id, farmId]);
  // the selected device is no longer in a successfully read list: the pane says so
  useEffect(() => {
    if (deviceGone(sel.id, collars.data, gateways.data)) sel.markGone();
  }, [sel.id, collars.data, gateways.data]);
  useHardwareBack(navigation, () => {
    const d = listBack(adding && two, two && !!sel.id);
    if (d === 'leave') return false;
    if (d === 'closeForm') setAdding(false);
    else sel.close();
    return true;
  });
  // 840 -> 839 with a device open: it becomes the stack screen (back returns here, to the list). With the form open the form stays in front, inline.
  const prevTwo = useRef(two);
  useEffect(() => {
    const was = prevTwo.current;
    prevTwo.current = two;
    if (leavingTwoPane(was, two, sel.id, navigation.isFocused?.() ?? true, adding)) navigation.navigate('DeviceDetail', { deviceKey: sel.id, from: 'collars' });
  }, [two]);

  const openDevice = (key: string) => (two ? (setAdding(false), sel.select(key)) : navigation.navigate('DeviceDetail', { deviceKey: key, from: 'collars' }));

  const form = (
    <View style={styles.addBox}>
      <Text style={typography.caption}>{tr('collars.codeHint')}</Text>
      <FormInput
        testID="collar-code"
        style={styles.codeInput}
        value={code}
        onChangeText={onCode}
        keyboardType="number-pad"
        inputMode="numeric"
        returnKeyType="done"
        onSubmitEditing={() => COLLAR_CODE_RE.test(code) && !busy && submit()}
        autoComplete="off"
        autoCorrect={false}
        maxLength={8}
        placeholder="00000000"
        placeholderTextColor={colors.ink3}
        accessibilityLabel={tr('collars.code.a11y')}
      />
      <Text style={[typography.caption, { color: colors.ink2 }]}>{tr('collars.code.count', { n: code.length })}</Text>
      {formError && <Text accessibilityLiveRegion="polite" style={[typography.caption, { color: colors.signal }]}>{txt(formError)}</Text>}
      <TouchableOpacity
        testID="collar-submit"
        style={[styles.btnSubmit, !COLLAR_CODE_RE.test(code) && { opacity: 0.5 }]}
        onPress={submit}
        disabled={busy || !COLLAR_CODE_RE.test(code)}
        accessibilityRole="button"
        accessibilityState={{ disabled: busy || !COLLAR_CODE_RE.test(code), busy }}
      >
        {busy ? <ActivityIndicator color={colors.onPrimary} /> : <Text style={styles.btnSubmitText}>{tr('collars.addSubmit')}</Text>}
      </TouchableOpacity>
    </View>
  );

  const list = (
    <KeyboardShell>
    <View style={[styles.container, { paddingTop: topPad }]}>
      <View style={styles.headerRow}>
        <Text accessibilityRole="header" style={typography.title1}>{tr('collars.title', { n: countText(collarKind, items.length) })}{collarNote ? ` · ${tr(collarNote)}` : ''}</Text>
        {isOwner && (
          <TouchableOpacity testID="collar-add" style={styles.btnAdd} onPress={() => setAdding(!adding)} accessibilityRole="button" accessibilityState={{ expanded: adding }}>
            <Text style={styles.btnAddText}>{adding ? tr('common.cancel') : tr('collars.add')}</Text>
          </TouchableOpacity>
        )}
      </View>

      {/* one pane: the form opens here as before; two panes: it is the right pane */}
      {adding && !two && form}

      {notice && <Text accessibilityLiveRegion="polite" style={[typography.caption, { color: colors.ok, marginBottom: spacing.sm }]}>{txt(notice)}</Text>}

      <StateBox
        loading={collars.loading && !collars.data}
        error={collars.error}
        empty={!collars.loading && !collars.error && items.length === 0 ? tr('collars.empty') : null}
        onRetry={collars.reload}
      />

      <FlatList
        data={items}
        keyExtractor={(item) => item.deviceId}
        extraData={two ? sel.id : null}
        ListHeaderComponent={gateways.data || gateways.error ? <GatewaySection list={gateways.data ?? []} isOwner={isOwner} chosen={two && !adding ? sel.id : null} failed={!!gateways.error} onOpen={(g) => openDevice(gatewayKey(g.id))} /> : null}
        refreshing={collars.loading && !!collars.data}
        onRefresh={collars.reload}
        renderItem={({ item }) => {
          const key = collarKey(item.deviceId);
          // with the registration form in the pane no row may look selected
          const chosen = two && !adding && sel.id === key;
          return (
            <View style={[styles.row, chosen && styles.rowChosen]}>
              <TouchableOpacity
                testID={`collar-row-${item.deviceId}`}
                style={{ flex: 1 }}
                accessibilityRole="button"
                accessibilityState={two ? { selected: chosen } : undefined}
                {...(two ? ({ 'aria-selected': chosen } as object) : {})}
                onPress={() => openDevice(key)}
              >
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
              </TouchableOpacity>

              {item.animalId && (
                <TouchableOpacity
                  style={styles.btnAction}
                  accessibilityRole="button"
                  onPress={() => navigation.navigate('Profile', { animalId: item.animalId })}
                >
                  <Text style={styles.btnActionText}>{tr('common.profile')}</Text>
                </TouchableOpacity>
              )}
            </View>
          );
        }}
        keyboardShouldPersistTaps="handled"
      />
    </View>
    </KeyboardShell>
  );

  const detail = adding ? (
    <KeyboardShell>
      <FormScroll contentContainerStyle={[styles.detailBox, { flex: undefined, flexGrow: 1, paddingTop: topPad }]}>
        <Text accessibilityRole="header" style={typography.title1}>{tr('collars.form.title')}</Text>
        {form}
      </FormScroll>
    </KeyboardShell>
  ) : sel.id ? (
    <DeviceDetail
      key={`${user?.id ?? ''}|${farmId ?? ''}|${sel.id}`}
      deviceKey={sel.id}
      collars={collars}
      gateways={gateways}
      navigation={navigation}
      showBack={false}
      focusHeading={sel.focusId === sel.id}
      onFocused={sel.focusDone}
    />
  ) : (
    <View style={[styles.detailBox, { paddingTop: topPad }]}>
      <Text accessibilityLiveRegion="polite" style={[typography.body, { color: colors.ink2 }]}>{tr(sel.gone ? 'collars.detail.gone' : 'collars.detail.empty')}</Text>
    </View>
  );

  return <ListDetail panes={layout.panes} list={list} detail={detail} />;
};

const GatewaySection: React.FC<{ list: Gateway[]; isOwner: boolean; chosen: string | null; failed?: boolean; onOpen: (g: Gateway) => void }> = ({ list, isOwner, chosen, failed, onOpen }) => {
  const t = useTheme();
  const { t: tr, fmt } = useI18n();
  const { colors, spacing, typography, radius } = t;
  const live = list.filter((g) => g.status !== 'REVOKED');
  if (!live.length && !failed) return null;
  return (
    <View style={{ marginBottom: spacing.lg, gap: spacing.sm }} accessibilityLabel={tr('gw.a11y')}>
      {failed && <Text accessibilityLiveRegion="polite" style={[typography.caption, { color: colors.signal }]}>{tr('gw.readFailed')}</Text>}
      {live.length > 0 && <Text style={typography.bodyL}>{tr('gw.title', { n: live.length })}</Text>}
      {live.map((g) => (
        <TouchableOpacity
          key={g.id}
          testID={`gateway-row-${g.id}`}
          accessibilityRole="button"
          accessibilityState={chosen !== null ? { selected: chosen === gatewayKey(g.id) } : undefined}
          {...(chosen !== null ? ({ 'aria-selected': chosen === gatewayKey(g.id) } as object) : {})}
          onPress={() => onOpen(g)}
          style={{ backgroundColor: colors.surface1, borderRadius: radius.md, padding: spacing.md, borderWidth: chosen === gatewayKey(g.id) ? 2 : 1, borderColor: chosen === gatewayKey(g.id) ? colors.primary : colors.borderSubtle, gap: spacing.xs }}
        >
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
        </TouchableOpacity>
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
  detailBox: { flex: 1, paddingHorizontal: spacing.lg, gap: spacing.md },
  rowChosen: { borderColor: colors.primary, borderWidth: 2 },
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

