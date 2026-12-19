import React, { useRef, useEffect, useState } from 'react';
import { serverNow } from '../services/serverClock';
import { View, Text, ScrollView } from 'react-native';
import { CaretDown } from 'phosphor-react-native/lib/module/icons/CaretDown';
import { CaretUp } from 'phosphor-react-native/lib/module/icons/CaretUp';
import { MapTrifold } from 'phosphor-react-native/lib/module/icons/MapTrifold';
import { ArrowsLeftRight } from 'phosphor-react-native/lib/module/icons/ArrowsLeftRight';
import { SpeakerHigh } from 'phosphor-react-native/lib/module/icons/SpeakerHigh';
import { Vibrate } from 'phosphor-react-native/lib/module/icons/Vibrate';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { api } from '../services/api';
import { errorTx } from '../services/errors';
import { useLoad } from '../state/useLoad';
import { useSession } from '../state/session';
import { tx } from '../i18n/translate';
import type { Tx } from '../i18n/types';
import { StateBox, StatusMark, statusLabel, connLabel, DemoBadge } from '../components';
import { bindPanelState } from './bindPanel';
import { useTopPad } from '../state/useTopPad';
import { columnStyle } from '../navigation/layout';
import { focusNode } from '../state/focusNode';
import { useLayout } from '../navigation/useLayout';
import { useHerdSelection } from '../state/herdSelection';
import { enteringTwoPane } from '../navigation/herdPane';
import { Banner, Button, Divider, LabelValueRow, ListRow, SectionTitle, Snackbar, TopBar, Touch } from '../ui';
import { CaretRight } from 'phosphor-react-native/lib/module/icons/CaretRight';
import { Broadcast } from 'phosphor-react-native/lib/module/icons/Broadcast';
import { PathIcon as Path } from 'phosphor-react-native/lib/module/icons/Path';
import { deliveryOf } from '../services/delivery';
import { profileFenceLine } from '../services/deliveryText';
import { collarKey } from '../services/deviceView';
import { MiniMap } from '../map/MiniMap';
import { toMapFences } from '../map/convert';
import { positionConfidence } from '../map/confidence';
import { outsideFrom, outsideReliable } from '../map/outside';
import { outsideLine } from '../services/outsideText';
import { useMotion } from '../track/useMotion';
import { motionLine } from '../services/motionText';

export interface AnimalDetailProps {
  animalId: string;
  navigation: any;
  /** the stack screen has a Back button; the right pane of the herd does not */
  showBack: boolean;
  /** after an action that changed the animal or its collar: the host refreshes its own list too */
  onChanged?: () => void;
  /** true when the user just picked this animal in the list: focus goes to the heading (not on a plain layout change) */
  focusHeading?: boolean;
  onFocused?: () => void;
}

/** The animal's detail: shared by the stack screen (one pane) and the right pane of the herd (two panes). Its data, errors and
 *  loading are its own, keyed by account + farm + animal id. */
export const AnimalDetail: React.FC<AnimalDetailProps> = ({ animalId, navigation, showBack, onChanged, focusHeading, onFocused }) => {
  const t = useTheme();
  const { t: tr, tx: txt, fmt } = useI18n();
  const { colors, typography } = t;
  const topPad = useTopPad();
  const { canEditBoundaries, refreshAccess } = useSession();
  const [feedback, setFeedback] = useState<{ text: Tx; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);

  // keyed by the animal id: another id in the same mounted screen never shows (or acts on) the previous animal
  const animal = useLoad(() => api.getAnimal(animalId), navigation, animalId);
  const currentId = useRef(animalId);
  currentId.current = animalId;
  useEffect(() => {
    setFeedback(null);
    setBusy(false);
  }, [animalId]);
  const collars = useLoad(() => api.getCollars(), navigation);
  const pens = useLoad(() => api.getGeofences(), navigation);

  const headingRef = useRef<Text>(null);
  const a = animal.data?.id === animalId ? animal.data : null;
  // a new selection moves focus to the detail heading once the animal is shown
  useEffect(() => {
    if (!a || !focusHeading) return;
    focusNode(headingRef.current);
    onFocused?.();
  }, [a?.id, focusHeading]); // never the detail of another animal
  const collar = a?.collarId ? collars.data?.find((c) => c.deviceId === a.collarId) : undefined;
  const penName = a?.penId ? pens.data?.find((p) => p.id === a.penId)?.name ?? tr('pen.default') : tr('pen.none');
  const fenceLine = a?.penId && collar && collars.data ? profileFenceLine(tr, fmt, deliveryOf(collar.geofenceSync, collar.status, collar.lastSeenAt, serverNow()), serverNow()) : null;
  const motion = useMotion(a && a.lat != null && a.lng != null ? a.id : null, a?.lastSeenAt);
  const motionText = motionLine(tr, motion, true);
  const freeCollars = (collars.data ?? []).filter((c) => c.status === 'UNASSIGNED');

  const bindPanel = bindPanelState({ loading: collars.loading, hasData: collars.data !== null, failed: !!collars.error, freeCount: freeCollars.length });

  const run = async (fn: () => Promise<Tx>, conflict?: 'collarBound') => {
    const mine = animalId;
    setBusy(true);
    setFeedback(null);
    try {
      const text = await fn();
      if (currentId.current === mine) setFeedback({ text });
    } catch (e) {
      // the right was taken away meanwhile: the role and the farm switch are read again, the buttons follow the server
      if ((e as { code?: unknown })?.code === 'FORBIDDEN_ROLE') refreshAccess();
      if (currentId.current === mine) setFeedback({ text: errorTx(e, conflict), error: true });
    } finally {
      if (currentId.current === mine) setBusy(false);
    }
  };

  const sendTest = (signal: 'SOUND' | 'SPEAKER' | 'VIBRATION') =>
    run(async () => {
      await api.testSignal(a!.collarId!, signal);
      return tx('profile.queued');
    });

  const assign = (deviceId: string | null) =>
    run(async () => {
      if (deviceId) await api.assignCollar(deviceId, a!.id);
      else await api.assignCollar(a!.collarId!, null);
      animal.reload();
      collars.reload();
      onChanged?.();
      return tx(deviceId ? 'profile.bound' : 'profile.unbound');
    }, 'collarBound');

  const margin = showBack ? 16 : 24;
  const statusInk = a ? (a.status === 'danger' ? colors.danger : a.status === 'warning' ? colors.warning : a.status === 'ok' ? colors.ok : colors.offline) : colors.ink;
  const allFences = toMapFences(pens.data ?? [], (p) => p.name);
  const pen = a?.penId ? toMapFences((pens.data ?? []).filter((p) => p.id === a.penId), (p) => p.name)[0] ?? null : null;
  // an animal outside its pen: how far and on which side (from the last position, on the phone). The mini-map then draws the pen it is measured from,
  // the animal's own pen or, with none, the nearest one. The words only for a position that can be trusted.
  const outInfo = a && a.status === 'danger' && a.lat != null && a.lng != null ? outsideFrom({ lat: a.lat, lng: a.lng }, pen ? [pen] : allFences) : null;
  const outFence = outInfo ? allFences.find((f) => f.id === outInfo.fenceId) ?? null : null;
  const outText = outInfo && a && outsideReliable(positionConfidence(a, serverNow())) ? outsideLine(tr, outInfo) : null;
  const tests = [
    { signal: 'SPEAKER' as const, icon: SpeakerHigh, title: 'profile.speaker' as const, label: 'profile.testSpeaker' as const },
    { signal: 'VIBRATION' as const, icon: Vibrate, title: 'profile.motor' as const, label: 'profile.testVibro' as const },
  ];

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={[{ paddingTop: topPad, paddingBottom: 64 }, columnStyle('list')]}>
        <TopBar title={a ? a.name : tr('profile.back')} headingRef={headingRef} margin={margin} onBack={showBack ? () => navigation.goBack() : undefined} backLabel={tr('profile.back')} />

        <StateBox loading={animal.loading && !a} error={animal.error} onRetry={animal.reload} />
        {feedback?.error ? <Banner kind="danger" text={txt(feedback.text)} /> : null}

        {a && (
          <>
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', columnGap: 16, paddingHorizontal: margin, paddingVertical: 8 }}>
              <View style={{ paddingTop: 0 }}>
                <StatusMark status={a.status} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={[typography.bodyL, { fontWeight: '500', color: statusInk }]}>{statusLabel(tr, a.status)}</Text>
                {/* the tag can be long (a farm's own code): it has its own row below, with the label above it, not a line of the header */}
                {a.isDemo || a.breed ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8 }}>
                    {a.isDemo && <DemoBadge />}
                    {a.breed ? <Text style={[typography.bodySm, { color: colors.ink2, flexShrink: 1 }]}>{a.breed}</Text> : null}
                  </View>
                ) : null}
                {outText ? <Text testID="profile-outside" style={[typography.bodySm, { color: colors.ink }]}>{outText}</Text> : null}
                <Text style={[typography.bodySm, { color: colors.ink2 }]}>{`${tr('profile.link')}: ${fmt.ago(a.lastSeenAt)}`}</Text>
                {motionText ? <Text testID="profile-motion" accessibilityLabel={motion?.kind === 'unknown' ? undefined : `${motionText}. ${tr('motion.a11y')}`} style={[typography.bodySm, { color: colors.ink2 }]}>{motionText}</Text> : null}
              </View>
            </View>

            {a.lat != null && a.lng != null ? (
              <View style={{ paddingHorizontal: margin, paddingTop: 8 }}>
                <MiniMap
                  testID="profile-minimap"
                  noChip
                  fence={outFence ?? pen}
                  animals={[{ status: a.status, lat: a.lat, lng: a.lng }]}
                  buttonLabel={tr('profile.onMap')}
                  accessibilityLabel={tr('profile.onMap.a11y', { name: a.name })}
                  onOpen={() => navigation.navigate('Main', { screen: 'Map', params: { screen: 'MapHome', params: { focusAnimalId: a.id } } })}
                />
              </View>
            ) : null}

            {/* the common question is "where is she?": that is the filled button; moving to another pen is rare (tonal) */}
            {a.lat != null && a.lng != null ? (
              <View style={{ paddingHorizontal: margin, paddingTop: 16 }}>
                <Button block testID="profile-show-map" label={tr('profile.showMap')} icon={MapTrifold} onPress={() => navigation.navigate('Main', { screen: 'Map', params: { screen: 'MapHome', params: { focusAnimalId: a.id } } })} />
              </View>
            ) : null}
            {canEditBoundaries && (
              <View style={{ paddingHorizontal: margin, paddingTop: a.lat != null && a.lng != null ? 8 : 16 }}>
                <Button block variant={a.lat != null && a.lng != null ? 'tonal' : 'filled'} testID="profile-steer" label={tr('profile.steer')} icon={ArrowsLeftRight} disabled={busy} onPress={() => navigation.navigate('Steer', { animalIds: [a.id] })} />
              </View>
            )}

            <View style={{ paddingTop: 8 }}>
              <LabelValueRow stacked testID="profile-tag" margin={margin} label={tr('profile.tagLabel')} value={a.tag} />
              {/* outside the zone with no pen: the status word above already says it; "Не в загоне" would repeat it */}
              {a.status === 'danger' && !a.penId ? null : <LabelValueRow stacked margin={margin} label={tr('profile.pen')} value={fenceLine ? `${penName}\n${fenceLine}` : penName} />}
              {/* the collar is shown once: as the row with the 8-digit code below; here only "not bound" */}
              {!a.collarId ? <LabelValueRow stacked margin={margin} divider label={tr('profile.collar')} value={tr('common.unbound')} /> : null}
              {/* the v1 collar has no pulse sensor: a row that says "no data" forever is hidden, shown only when the server really sent a value */}
              {a.lastHeartRate != null ? <LabelValueRow stacked margin={margin} divider label={tr('profile.pulse')} value={tr('profile.bpm', { n: a.lastHeartRate })} /> : null}
              {/* the coordinates are a technical detail: one collapsed row, the numbers in the Russian notation (a decimal comma) */}
              <Touch
                testID="profile-more"
                radius={0}
                onPress={() => setMore((m) => !m)}
                accessibilityRole="button"
                accessibilityLabel={tr('profile.more')}
                accessibilityState={{ expanded: more }}
                style={{ minHeight: 56, flexDirection: 'row', alignItems: 'center', paddingHorizontal: margin, columnGap: 16 }}
              >
                <Text style={[typography.bodyL, { flex: 1 }]}>{tr('profile.more')}</Text>
                {more ? <CaretUp size={20} color={colors.ink2} weight="regular" /> : <CaretDown size={20} color={colors.ink2} weight="regular" />}
              </Touch>
              {more ? <LabelValueRow stacked margin={margin} label={tr('profile.coords')} value={a.lat != null && a.lng != null ? `${fmt.num(a.lat, { minFrac: 3, maxFrac: 3 })}; ${fmt.num(a.lng, { minFrac: 3, maxFrac: 3 })}` : tr('common.noData')} /> : null}
            </View>
            <View style={{ paddingTop: 8 }}>
              {collar ? (
                <ListRow
                  single
                  margin={margin}
                  testID="profile-collar-open"
                  leading={<Broadcast size={24} color={colors.ink} weight="regular" />}
                  trailing={<CaretRight size={20} color={colors.ink2} weight="regular" />}
                  accessibilityLabel={tr('profile.collar.open.a11y', { code: collar.code ?? collar.deviceId })}
                  onPress={() => navigation.navigate('DeviceDetail', { deviceKey: collarKey(collar.deviceId) })}
                >
                  <Text style={typography.bodyL}>{tr('profile.collar')}: {collar.code ?? collar.deviceId}</Text>
                </ListRow>
              ) : null}
              <ListRow
                single
                margin={margin}
                testID="profile-track"
                leading={<Path size={24} color={colors.ink} weight="regular" />}
                trailing={<CaretRight size={20} color={colors.ink2} weight="regular" />}
                onPress={() => navigation.navigate('Track', { animalId: a.id })}
              >
                <Text style={typography.bodyL}>{tr('profile.track')}</Text>
              </ListRow>
            </View>

            {!a.collarId && canEditBoundaries && (
              <View>
                <SectionTitle margin={margin}>{tr('profile.bindTitle')}</SectionTitle>
                {bindPanel.kind === 'loading' ? (
                  <StateBox loading />
                ) : bindPanel.kind === 'error' ? (
                  <StateBox error={collars.error ?? tr('err.generic')} onRetry={collars.reload} />
                ) : bindPanel.kind === 'empty' ? (
                  <Text style={[typography.body, { color: colors.ink2, paddingHorizontal: margin }]}>{tr('profile.noFree')}</Text>
                ) : (
                  freeCollars.map((c, i) => (
                    <View key={c.deviceId}>
                      {i > 0 ? <Divider inset={margin} /> : null}
                      <ListRow
                        single
                        margin={margin}
                        trailing={<Button variant="tonal" size="sm" label={tr('profile.bind')} disabled={busy || bindPanel.disabled} onPress={() => assign(c.deviceId)} />}
                      >
                        <Text style={[typography.bodyL, typography.tabular]}>{c.deviceId}</Text>
                      </ListRow>
                    </View>
                  ))
                )}
              </View>
            )}

            <SectionTitle margin={margin}>{tr('profile.testTitle')}</SectionTitle>
            <Text style={[typography.body, { color: colors.ink2, paddingHorizontal: margin, paddingBottom: 8 }]}>{tr('profile.testHint')}</Text>
            {a.collarId ? (
              tests.map((x, i) => (
                <View key={x.signal}>
                  {i > 0 ? <Divider inset={margin + 40} /> : null}
                  <ListRow
                    single
                    margin={margin}
                    leading={<x.icon size={24} color={colors.ink2} weight="regular" />}
                    trailing={<Button variant="tonal" size="sm" label={tr('profile.check')} accessibilityLabel={tr(x.label)} disabled={busy} onPress={() => sendTest(x.signal)} />}
                  >
                    <Text style={typography.bodyL}>{tr(x.title)}</Text>
                  </ListRow>
                </View>
              ))
            ) : (
              <Text style={[typography.body, { color: colors.ink2, paddingHorizontal: margin }]}>{tr(canEditBoundaries ? 'profile.needBind' : 'profile.bindNoRight')}</Text>
            )}

            {a.collarId && canEditBoundaries ? (
              <View style={{ paddingHorizontal: margin - 14, paddingTop: 32 }}>
                <Button variant="danger" label={tr('profile.unbind')} disabled={busy} onPress={() => assign(null)} />
              </View>
            ) : null}
          </>
        )}
      </ScrollView>
      {feedback && !feedback.error ? <Snackbar message={txt(feedback.text)} onDone={() => setFeedback(null)} bottom={16} margin={margin} testID="profile-toast" /> : null}
    </View>
  );
};

/** The stack screen (one pane). Opened from the herd list it carries `from: 'herd'`: when the window grows to two panes it becomes
 *  the right pane of the herd (same animal) and the stack closes. */
export const AnimalProfileScreen: React.FC<{ route: any; navigation: any }> = ({ route, navigation }) => {
  const animalId: string = route?.params?.animalId;
  const fromHerd = route?.params?.from === 'herd';
  const layout = useLayout();
  const { select } = useHerdSelection();
  const two = layout.panes !== null;
  useEffect(() => {
    if (!enteringTwoPane(two, fromHerd, navigation.isFocused?.() ?? true)) return;
    select(animalId, false);
    navigation.popTo('Main', { screen: 'Herd' }); // pops back to the existing Main: navigate() would push a second one
  }, [two, fromHerd, animalId]);
  return <AnimalDetail animalId={animalId} navigation={navigation} showBack />;
};

