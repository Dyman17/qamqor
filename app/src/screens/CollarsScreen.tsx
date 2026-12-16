import React, { useEffect, useRef, useState } from 'react';
import { View, Text, FlatList } from 'react-native';
import { Broadcast } from 'phosphor-react-native/lib/module/icons/Broadcast';
import { LinkBreak } from 'phosphor-react-native/lib/module/icons/LinkBreak';
import { Plus } from 'phosphor-react-native/lib/module/icons/Plus';
import { X } from 'phosphor-react-native/lib/module/icons/X';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { api, COLLAR_CODE_RE } from '../services/api';
import { errorTx } from '../services/errors';
import { tx } from '../i18n/translate';
import type { Tx } from '../i18n/types';
import { useLoad } from '../state/useLoad';
import { usePolling } from '../state/usePolling';
import { countKind, countNote, countText } from '../state/countState';
import { useSession } from '../state/session';
import { connLabel, DemoBadge, StatusMark } from '../components';
import { backhaulLabel, gatewayLinkLabel } from '../services/hw';
import type { Collar, Gateway } from '../types';
import { useTopPad } from '../state/useTopPad';
import { columnStyle } from '../navigation/layout';
import { KeyboardShell, FormScroll } from '../keyboard';
import { ListDetail } from '../navigation/ListDetail';
import { useLayout } from '../navigation/useLayout';
import { useCollarSelection } from '../state/collarSelection';
import { leavingTwoPane } from '../navigation/herdPane';
import { listBack } from '../navigation/backLevels';
import { useHardwareBack } from '../state/useHardwareBack';
import { cleanCode, collarKey, deviceGone, gatewayKey } from '../services/deviceView';
import { Banner, Button, Divider, EmptyState, Fab, Field, ListRow, SectionTitle, Skeleton, Snackbar, TopBar } from '../ui';
import { SettingsLink } from '../ui/SettingsLink';
import { DeviceDetail } from './DeviceDetail';

/** the mark of a collar in a row: only a deviation has one (the norm has no mark): the ring of a collar that is silent, the broken link of one that belongs to
 *  no animal. A green dot here would mean "heard", while on the Herd screen the same dot means "in the zone": one meaning per mark. */
const CollarMark: React.FC<{ status: Collar['status'] }> = ({ status }) => {
  const { colors } = useTheme();
  if (status === 'UNASSIGNED') return <LinkBreak size={24} color={colors.ink2} weight="regular" />;
  if (status === 'OFFLINE') return <StatusMark status="offline" />;
  return <View style={{ width: 24, height: 24 }} />;
};

export const CollarsScreen: React.FC<{ navigation: any; route?: any }> = ({ navigation, route }) => {
  const { colors, typography } = useTheme();
  const { t: tr, tx: txt, fmt } = useI18n();
  const topPad = useTopPad(0);
  const { isOwner, user, farmId } = useSession();
  const layout = useLayout();
  const two = layout.panes !== null;
  const sel = useCollarSelection();
  const collars = useLoad(() => api.getCollars(), navigation);
  // read-only status of the bases; null on an old server (no /gateways) or on a failed read: the section is simply absent
  // a failed read is NOT "no bases" (getGateways answers null itself for an old server)
  const gateways = useLoad(() => api.getGateways(), navigation);
  usePolling(navigation, [collars.poll, gateways.poll]);
  const [adding, setAdding] = useState(false);
  const submitting = useRef(false); // blocks a double tap before the state re-renders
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
    if (submitting.current) return;
    if (!COLLAR_CODE_RE.test(code)) return setFormError(tx('collars.err.code'));
    submitting.current = true;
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
      submitting.current = false;
      setBusy(false);
    }
  };

  // the map of an empty farm asks for this form (`add` = a stamp, so a second ask counts again); the owner only, as the buttons here
  const askedAdd = route?.params?.add;
  useEffect(() => {
    if (!askedAdd) return;
    if (isOwner) { sel.close(); setAdding(true); }
    navigation.setParams?.({ add: undefined });
  }, [askedAdd]);

  const items = collars.data ?? [];
  const collarKind = countKind(collars);
  const collarNote = countNote(collarKind);
  const validCode = COLLAR_CODE_RE.test(code);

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
  // the form is a level of its own (a whole screen on a phone, the right pane on a tablet): back closes it first
  useHardwareBack(navigation, () => {
    const d = listBack(adding, two && !!sel.id);
    if (d === 'leave') return false;
    if (d === 'closeForm') setAdding(false);
    else sel.close();
    return true;
  });
  // 840 -> 839 with a device open: it becomes the stack screen (back returns here, to the list). With the form open the form stays in front.
  const prevTwo = useRef(two);
  useEffect(() => {
    const was = prevTwo.current;
    prevTwo.current = two;
    if (leavingTwoPane(was, two, sel.id, navigation.isFocused?.() ?? true, adding)) navigation.navigate('DeviceDetail', { deviceKey: sel.id, from: 'collars' });
  }, [two]);

  const openDevice = (key: string) => (two ? (setAdding(false), sel.select(key)) : navigation.navigate('DeviceDetail', { deviceKey: key, from: 'collars' }));

  /** the registration form: a whole screen on a phone, the right pane on a tablet. The button is in the bottom bar, above the keyboard. */
  const formView = (margin: number) => (
    <KeyboardShell>
      <View style={{ flex: 1, backgroundColor: colors.surface0, paddingTop: topPad }}>
        <TopBar title={tr('collars.form.title')} onBack={() => setAdding(false)} backIcon={X} backLabel={tr('common.close')} backTestID="collar-form-close" margin={margin} />
        <FormScroll keyboardShouldPersistTaps="handled" contentContainerStyle={[{ paddingHorizontal: margin, paddingTop: 8, paddingBottom: 24 }, columnStyle('form')]} style={{ flex: 1 }}>
          <Field
            testID="collar-code"
            label={tr('collars.code.label')}
            accessibilityLabel={tr('collars.code.a11y')}
            help={tr('collars.code.help')}
            counter={tr('collars.code.count', { n: code.length })}
            error={formError ? txt(formError) : null}
            value={code}
            onChangeText={onCode}
            keyboardType="number-pad"
            inputMode="numeric"
            returnKeyType="done"
            onSubmitEditing={() => validCode && !busy && submit()}
            autoComplete="off"
            autoCorrect={false}
            maxLength={8}
            placeholder="00000000"
            style={typography.tabular}
          />
        </FormScroll>
        <View style={{ paddingHorizontal: margin, paddingVertical: 12, borderTopWidth: 1, borderTopColor: colors.borderSubtle }}>
          <Button testID="collar-submit" block label={tr('collars.addSubmit')} disabled={!validCode} loading={busy} onPress={submit} />
        </View>
      </View>
    </KeyboardShell>
  );

  // a failed first load: the title stays "Ошейники"; the failure is told by the banner under it, once
  const header = (
    <View>
      <TopBar title={tr('collars.title')} end={<SettingsLink navigation={navigation} />} count={collarKind === 'unavailable' ? null : `${countText(collarKind, items.length)}${collarNote ? ` · ${tr(collarNote)}` : ''}`} />
      {collars.error ? <Banner kind="danger" text={collars.error} actionLabel={tr('common.retry')} onAction={collars.reload} /> : null}
    </View>
  );

  const empty =
    collars.loading && !collars.data ? (
      <Skeleton rows={5} label={tr('count.loading')} />
    ) : !collars.loading && !collars.error && items.length === 0 ? (
      <EmptyState
        icon={Broadcast}
        title={tr('collars.empty')}
        text={tr('collars.empty.hint')}
        action={isOwner ? <Button testID="collar-add" label={tr('collars.addSubmit')} icon={Plus} onPress={() => setAdding(true)} /> : undefined}
      />
    ) : null;

  const list = (
    <View style={{ flex: 1, backgroundColor: colors.surface0, ...columnStyle('list'), paddingTop: topPad }}>
      <FlatList
        data={items}
        keyExtractor={(item) => item.deviceId}
        extraData={two ? sel.id : null}
        ListHeaderComponent={header}
        ListEmptyComponent={empty}
        ListFooterComponent={
          gateways.data || gateways.error ? (
            <GatewaySection list={gateways.data ?? []} isOwner={isOwner} chosen={two && !adding ? sel.id : null} failed={!!gateways.error} onRetry={gateways.reload} onOpen={(g) => openDevice(gatewayKey(g.id))} />
          ) : null
        }
        ItemSeparatorComponent={() => <Divider inset={56} />}
        refreshing={collars.loading && !!collars.data}
        onRefresh={collars.reload}
        contentContainerStyle={{ paddingBottom: 96 }}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item }) => {
          const key = collarKey(item.deviceId);
          // with the registration form in the pane no row may look selected
          const chosen = two && !adding && sel.id === key;
          // online has no word (the norm has no colour); a deviation is said in words
          const word = item.status === 'OFFLINE' ? connLabel(tr, item.status) : null;
          const who = item.animalName ?? tr('common.unbound');
          const ago = item.status !== 'UNASSIGNED' && item.lastSeenAt ? fmt.ago(item.lastSeenAt) : '';
          const name = item.code ?? item.deviceId;
          const codeLine = tr('collars.rowCode', { code: name });
          return (
            <ListRow
              testID={`collar-row-${item.deviceId}`}
              selected={chosen}
              leading={<CollarMark status={item.status} />}
              trailing={ago ? <Text style={[typography.caption, typography.tabular, { fontWeight: '400', color: colors.ink2 }]}>{ago}</Text> : undefined}
              accessibilityRole="button"
              accessibilityLabel={[who, word, codeLine, ago].filter(Boolean).join(', ')}
              accessibilityState={two ? { selected: chosen } : undefined}
              {...(two ? { 'aria-selected': chosen } : {})}
              onPress={() => openDevice(key)}
            >
              {/* the animal first, as on the Herd screen; the collar code is the second line */}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8 }}>
                {item.isDemo && <DemoBadge />}
                <Text style={[typography.bodyL, { fontWeight: '500', flexShrink: 1 }]}>{who}</Text>
              </View>
              <Text style={[typography.bodySm, typography.tabular, { color: colors.ink2 }]}>
                {word ? <Text style={{ fontWeight: '500', color: colors.offline }}>{`${word} · `}</Text> : null}
                {codeLine}
              </Text>
            </ListRow>
          );
        }}
      />
      {isOwner && !adding && items.length > 0 ? <Fab testID="collar-add" label={tr('collars.fab')} icon={Plus} onPress={() => setAdding(true)} style={{ position: 'absolute', right: 16, bottom: 16 }} /> : null}
      <Snackbar message={notice ? txt(notice) : null} onDone={() => setNotice(null)} bottom={items.length > 0 && isOwner ? 88 : 16} testID="collar-toast" />
    </View>
  );

  const detail = adding ? (
    formView(24)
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
    <View accessibilityLiveRegion="polite" style={{ flex: 1, justifyContent: 'center', paddingTop: topPad, paddingBottom: 48 }}>
      <EmptyState icon={Broadcast} margin={24} title={tr(sel.gone ? 'collars.detail.gone' : 'collars.detail.emptyTitle')} text={sel.gone ? undefined : tr('collars.detail.empty')} />
    </View>
  );

  // one pane: the form takes the whole screen; two panes: it is the right pane
  return adding && !two ? formView(16) : <ListDetail panes={layout.panes} list={list} detail={detail} />;
};

const GatewaySection: React.FC<{ list: Gateway[]; isOwner: boolean; chosen: string | null; failed?: boolean; onRetry: () => void; onOpen: (g: Gateway) => void }> = ({ list, isOwner, chosen, failed, onRetry, onOpen }) => {
  const { colors, typography } = useTheme();
  const { t: tr, fmt } = useI18n();
  const live = list.filter((g) => g.status !== 'REVOKED');
  if (!live.length && !failed) return null;
  return (
    <View accessibilityLabel={tr('gw.a11y')}>
      {failed ? (
        <View style={{ paddingTop: 16 }}>
          <Banner kind="danger" text={tr('gw.readFailed')} actionLabel={tr('common.retry')} onAction={onRetry} />
        </View>
      ) : null}
      {live.length > 0 ? <SectionTitle count={live.length}>{tr('gw.title')}</SectionTitle> : null}
      {live.map((g, i) => {
        const on = chosen === gatewayKey(g.id);
        const online = g.linkStatus === 'ONLINE';
        const ago = g.lastHeartbeatAt ? fmt.ago(g.lastHeartbeatAt) : '';
        const link = gatewayLinkLabel(tr, g.linkStatus);
        const sub = tr('gw.rowSub', { link, channel: `${backhaulLabel(tr, g.backhaul)}${g.backhaulRssi != null ? ` ${tr('gw.rssi', { n: g.backhaulRssi })}` : ''}`, heard: g.collarsHeard.length });
        return (
          <View key={g.id}>
            {i > 0 ? <Divider inset={56} /> : null}
            <ListRow
              testID={`gateway-row-${g.id}`}
              selected={on}
              leading={online ? <View style={{ width: 24, height: 24 }} /> : <StatusMark status="offline" />}
              trailing={ago ? <Text style={[typography.caption, typography.tabular, { fontWeight: '400', color: colors.ink2 }]}>{ago}</Text> : undefined}
              accessibilityRole="button"
              accessibilityLabel={[g.name, sub, ago].filter(Boolean).join(', ')}
              accessibilityState={chosen !== null ? { selected: on } : undefined}
              {...(chosen !== null ? { 'aria-selected': on } : {})}
              onPress={() => onOpen(g)}
            >
              <Text style={[typography.bodyL, { fontWeight: '500' }]}>{g.name}</Text>
              <Text style={[typography.bodySm, { color: colors.ink2 }]}>{sub}</Text>
              {!online && g.linkStatus === 'OFFLINE' ? <Text style={[typography.bodySm, { color: colors.ink, paddingTop: 4 }]}>{tr('gw.offlineNote')}</Text> : null}
              {g.unknownHeard.length > 0 ? (
                <Text style={[typography.bodySm, { color: colors.ink2, paddingTop: 4 }]}>{tr(isOwner ? 'gw.unknownOwner' : 'gw.unknownWorker', { codes: g.unknownHeard.map((u) => u.code).join(', ') })}</Text>
              ) : null}
            </ListRow>
          </View>
        );
      })}
    </View>
  );
};
