import React, { useState } from 'react';
import { View, Text, ScrollView } from 'react-native';
import { CaretRight } from 'phosphor-react-native/lib/module/icons/CaretRight';
import { CaretDown } from 'phosphor-react-native/lib/module/icons/CaretDown';
import { CaretUp } from 'phosphor-react-native/lib/module/icons/CaretUp';
import { Polygon } from 'phosphor-react-native/lib/module/icons/Polygon';
import { PencilSimple } from 'phosphor-react-native/lib/module/icons/PencilSimple';
import { CheckCircle } from 'phosphor-react-native/lib/module/icons/CheckCircle';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { StateBox, DemoBadge } from '../components';
import { useTopPad } from '../state/useTopPad';
import { columnStyle } from '../navigation/layout';
import { Banner, Button, Dialog, Divider, EmptyState, LabelValueRow, ListRow, SectionTitle, Skeleton, Snackbar, Touch, TopBar } from '../ui';
import { useSession } from '../state/session';
import { useNotice } from '../state/useNotice';
import { leaveNotice } from '../state/notice';
import { api } from '../services/api';
import { MiniMap } from '../map/MiniMap';
import { toMapFences } from '../map/convert';
import { collarKey } from '../services/deviceView';
import { deliveryText, deliveryWord, penHeadline } from '../services/deliveryText';
import { freshnessOf, relativeTimeAllowed } from '../state/freshness';
import type { DeliveryRow } from '../services/delivery';
import { DeliveryGlyph, PenGlyph, useDeliveryInk } from './DeliveryMark';
import { animalsOfPen, usePenData } from './penData';

/**
 * One pen (next.md section 2): the FIRST line is whether the border has reached the collars ("3 из 5") with one honest sentence; then the pen,
 * the collars that have not confirmed it (a row each, into the collar), those the server has no word on, and the confirmed ones folded away.
 * Nothing here is green but a collar-confirmed border; the "change the border" and "delete the pen" actions of the design belong to the editor phase.
 */
export const PenScreen: React.FC<{ route: any; navigation: any }> = ({ route, navigation }) => {
  const penId: string = route?.params?.penId;
  const { colors, typography } = useTheme();
  const { t: tr, fmt } = useI18n();
  const topPad = useTopPad(0);
  const ink = useDeliveryInk();
  const { pens, animals, collars, now, deliveries } = usePenData(navigation);
  const [open, setOpen] = useState(false);
  const { isOwner, canEditBoundaries } = useSession();
  const [notice, clearNotice] = useNotice(navigation);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteFailed, setDeleteFailed] = useState(false);
  const doDelete = async () => {
    if (deleting) return;
    setDeleting(true);
    setDeleteFailed(false);
    try {
      await api.deleteGeofence(penId);
      leaveNotice('fe.del.done');
      setConfirmDelete(false);
      navigation.goBack();
    } catch {
      setDeleteFailed(true);
    } finally {
      setDeleting(false);
    }
  };
  const pen = pens.data?.find((p) => p.id === penId) ?? null;
  const d = pen ? deliveries.get(pen.id) : undefined;
  const head = d ? penHeadline(tr, fmt, d) : null;
  const live = relativeTimeAllowed(freshnessOf(collars.meta, now));
  const when = (iso: string | null) => (iso ? (live ? fmt.ago(iso) : fmt.stamp(iso)) : tr('collars.f.none'));
  const reload = () => {
    pens.reload();
    animals.reload();
    collars.reload();
  };
  const located = pen ? animalsOfPen(animals.data, pen).filter((a) => a.lat != null && a.lng != null).map((a) => ({ status: a.status, lat: a.lat as number, lng: a.lng as number })) : [];
  const fence = pen ? toMapFences([pen], (p) => p.name)[0] ?? null : null;
  const points = fence && fence.ring.length > 1 ? fence.ring.length - (fence.ring[0].lat === fence.ring[fence.ring.length - 1].lat && fence.ring[0].lng === fence.ring[fence.ring.length - 1].lng ? 1 : 0) : 0;
  const bad = d?.kind === 'bad';

  const collarRow = (r: DeliveryRow, i: number, withWord: boolean) => {
    const c = ink(r.info);
    const state = deliveryWord(tr, r.info);
    return (
      <View key={r.deviceId}>
        {i > 0 ? <Divider inset={56} /> : null}
        <ListRow
          testID={`pen-collar-${r.deviceId}`}
          leading={<DeliveryGlyph info={r.info} />}
          trailing={<CaretRight size={20} color={colors.ink2} weight="regular" />}
          accessibilityLabel={tr('pen.collarOpen.a11y', { name: r.animalName, state })}
          onPress={() => navigation.navigate('DeviceDetail', { deviceKey: collarKey(r.deviceId) })}
        >
          <Text style={[typography.bodyL, { fontWeight: '500' }]}>{r.animalName}</Text>
          {withWord ? <Text style={[typography.bodySm, { fontWeight: '500', color: c.word }]}>{state}</Text> : null}
          <Text style={[typography.bodySm, typography.tabular, { color: colors.ink2 }]}>{r.code ?? r.deviceId}</Text>
          <Text style={[typography.bodySm, { color: colors.ink2 }]}>{tr('pen.rowLast', { when: when(r.lastSeenAt) })}</Text>
        </ListRow>
      </View>
    );
  };

  return (
    <View testID="pen-screen" style={{ flex: 1, backgroundColor: colors.surface0 }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={[{ paddingTop: topPad, paddingBottom: 64 }, columnStyle('list')]}>
        <TopBar title={pen ? (pen.isDemo ? tr('map.demoName', { name: pen.name }) : pen.name) : tr('pens.title')} onBack={() => navigation.goBack()} backLabel={tr('pens.title')} backTestID="pen-back" />
        <StateBox loading={pens.loading && !pens.data} rows={3} error={pens.error} onRetry={reload} />
        {pens.data && !pen ? <EmptyState icon={Polygon} title={tr('pen.gone')} /> : null}

        {pen ? (
          <>
            {pen.isDemo ? <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}><DemoBadge /></View> : null}
            {/* the first line of the screen: has the border reached the collars */}
            {head ? (
              <View testID="pen-head" accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'flex-start', columnGap: 16, paddingHorizontal: 16, paddingVertical: 8 }}>
                <View style={{ paddingTop: 0 }}>
                  <PenGlyph kind={d?.kind ?? 'unavailable'} />
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text testID="pen-head-title" style={[typography.title2, { color: bad ? colors.danger : colors.ink }]}>{head.title}</Text>
                  <Text style={[typography.bodySm, { color: colors.ink2 }]}>{head.sub}</Text>
                </View>
              </View>
            ) : collars.loading && !collars.data ? (
              <Skeleton rows={1} label={tr('count.loading')} />
            ) : collars.error ? (
              <Banner kind="danger" text={collars.error} actionLabel={tr('common.retry')} onAction={collars.reload} />
            ) : null}

            <View style={{ paddingHorizontal: 16, paddingTop: 16 }}>
              <MiniMap
                testID="pen-minimap"
                fence={fence}
                animals={located}
                buttonLabel={tr('profile.onMap')}
                accessibilityLabel={tr('profile.onMap')}
                onOpen={() => navigation.navigate('Main', { screen: 'Map', params: { screen: 'MapHome' } })}
              />
            </View>

            {canEditBoundaries ? (
              <View style={{ paddingHorizontal: 16, paddingTop: 16, alignItems: 'flex-start' }}>
                <Button testID="pen-edit" variant="tonal" icon={PencilSimple} label={tr('fe.edit')} onPress={() => navigation.navigate('FenceEditor', { penId: pen.id })} />
              </View>
            ) : null}

            {d && d.waiting.length > 0 ? (
              <View>
                <SectionTitle count={d.waiting.length}>{tr('pen.waiting')}</SectionTitle>
                {d.waiting.map((r, i) => collarRow(r, i, true))}
              </View>
            ) : null}
            {d && d.unknown.length > 0 ? (
              <View>
                <SectionTitle count={d.unknown.length}>{tr('pen.noData')}</SectionTitle>
                {d.unknown.map((r, i) => collarRow(r, i, true))}
              </View>
            ) : null}
            {d && d.confirmed > 0 ? (
              <View style={{ paddingTop: d.waiting.length + d.unknown.length > 0 ? 0 : 16 }}>
                {d.waiting.length + d.unknown.length > 0 ? <Divider inset={56} /> : null}
                <ListRow
                  single
                  testID="pen-confirmed-toggle"
                  leading={<CheckCircle size={24} color={colors.ok} weight="fill" />}
                  trailing={open ? <CaretUp size={20} color={colors.ink2} weight="regular" /> : <CaretDown size={20} color={colors.ink2} weight="regular" />}
                  accessibilityLabel={`${tr('pen.confirmed', { n: d.confirmed })}. ${tr(open ? 'pen.confirmed.hide' : 'pen.confirmed.toggle')}`}
                  accessibilityState={{ expanded: open }}
                  {...({ 'aria-expanded': open } as object)}
                  onPress={() => setOpen((v) => !v)}
                >
                  <Text style={typography.bodyL}>{tr('pen.confirmed', { n: d.confirmed })}</Text>
                </ListRow>
                {open ? d.confirmedRows.map((r, i) => (
                  <View key={r.deviceId}>
                    <Divider inset={56} />
                    <ListRow
                      testID={`pen-collar-${r.deviceId}`}
                      leading={<DeliveryGlyph info={r.info} />}
                      trailing={<CaretRight size={20} color={colors.ink2} weight="regular" />}
                      accessibilityLabel={tr('pen.collarOpen.a11y', { name: r.animalName, state: deliveryWord(tr, r.info) })}
                      onPress={() => navigation.navigate('DeviceDetail', { deviceKey: collarKey(r.deviceId) })}
                    >
                      <Text style={[typography.bodyL, { fontWeight: '500' }]}>{r.animalName}</Text>
                      <Text style={[typography.bodySm, typography.tabular, { color: colors.ink2 }]}>{deliveryText(tr, fmt, r.info, now)}</Text>
                    </ListRow>
                  </View>
                )) : null}
              </View>
            ) : null}
            {d && (d.noCollar > 0 || d.serverOnly > 0) ? (
              <View style={{ paddingHorizontal: 16, paddingTop: 16, rowGap: 4 }}>
                {d.serverOnly > 0 ? <Text style={[typography.bodySm, { color: colors.ink2 }]}>{tr('pen.serverLine', { n: d.serverOnly })}</Text> : null}
                {d.noCollar > 0 ? <Text style={[typography.bodySm, { color: colors.ink2 }]}>{tr('pen.noCollarLine', { n: d.noCollar })}</Text> : null}
              </View>
            ) : null}

            <SectionTitle>{tr('pen.about')}</SectionTitle>
            <LabelValueRow margin={16} label={tr('pen.f.animals')} value={String(animals.data ? animalsOfPen(animals.data, pen).length : pen.animalsCount)} />
            <LabelValueRow margin={16} divider label={tr('pen.f.area')} value={tr('pens.area', { n: fmt.num(pen.areaHa, { minFrac: 1, maxFrac: 1 }) })} />
            {points > 0 ? <LabelValueRow margin={16} divider label={tr('pen.f.points')} value={String(points)} /> : null}
            {isOwner ? (
              <View style={{ paddingHorizontal: 16, paddingTop: 24, alignItems: 'flex-start' }}>
                <Button testID="pen-delete" variant="danger" label={tr('fe.del')} onPress={() => { setDeleteFailed(false); setConfirmDelete(true); }} />
              </View>
            ) : null}
          </>
        ) : null}
      </ScrollView>
      {notice ? <Snackbar testID="pen-notice" message={tr(notice as never)} onDone={clearNotice} bottom={16} /> : null}
      {pen ? (
        <Dialog
          visible={confirmDelete}
          testID="pen-delete-dialog"
          title={tr('fe.del.t', { name: pen.name })}
          onClose={() => !deleting && setConfirmDelete(false)}
          actions={
            <>
              <Button testID="pen-delete-cancel" size="sm" variant="text" label={tr('common.cancel')} onPress={() => setConfirmDelete(false)} disabled={deleting} />
              <Button testID="pen-delete-confirm" size="sm" variant="dangerFilled" label={tr('fe.del')} loading={deleting} onPress={() => void doDelete()} />
            </>
          }
        >
          <Text style={[typography.body, { color: colors.ink2 }]}>{tr('fe.del.body')}</Text>
          {deleteFailed ? <Text testID="pen-delete-fail" style={[typography.bodySm, { color: colors.danger }]}>{tr('fe.del.fail')}</Text> : null}
        </Dialog>
      ) : null}
    </View>
  );
};
