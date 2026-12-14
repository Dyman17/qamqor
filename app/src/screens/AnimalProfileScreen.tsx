import { ArrowLeft } from 'phosphor-react-native/lib/module/icons/ArrowLeft';
import React, { useState, useMemo, useRef, useEffect } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ScrollView } from 'react-native';
import { useTheme, Theme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { api } from '../services/api';
import { errorTx } from '../services/errors';
import { useLoad } from '../state/useLoad';
import { useSession } from '../state/session';
import { tx } from '../i18n/translate';
import type { Tx } from '../i18n/types';
import { StateBox, statusLabel, connLabel, DemoBadge } from '../components';
import { bindPanelState } from './bindPanel';
import { useTopPad } from '../state/useTopPad';
import { columnStyle, mainButtonStyle } from '../navigation/layout';
import { focusNode } from '../state/focusNode';
import { useLayout } from '../navigation/useLayout';
import { useHerdSelection } from '../state/herdSelection';
import { enteringTwoPane } from '../navigation/herdPane';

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
  const { colors, spacing, typography, hit, fs } = t;
  const styles = useMemo(() => createStyles(t), [t]);
  const topPad = useTopPad();
  const { canEditBoundaries } = useSession();
  const [feedback, setFeedback] = useState<{ text: Tx; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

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
      if (currentId.current === mine) setFeedback({ text: errorTx(e, conflict), error: true });
    } finally {
      if (currentId.current === mine) setBusy(false);
    }
  };

  const sendTest = (signal: 'SOUND' | 'SPEAKER' | 'BUZZER' | 'VIBRATION') =>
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

  return (
    <ScrollView style={[styles.container, { paddingTop: topPad }]}>
      {showBack && (
        <TouchableOpacity style={styles.backButton} onPress={() => navigation.goBack()}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
            <ArrowLeft color={colors.primary} size={fs(18)} weight="regular" />
            <Text style={styles.backText}>{tr('profile.back')}</Text>
          </View>
        </TouchableOpacity>
      )}

      <StateBox loading={animal.loading && !a} error={animal.error} onRetry={animal.reload} />

      {a && (
        <>
          <View style={styles.card}>
            <View style={styles.headerRow}>
              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                  <Text ref={headingRef} accessibilityRole="header" {...({ tabIndex: -1 } as object)} style={[typography.title1, { flexShrink: 1 }]}>{a.name}</Text>
                  {a.isDemo && <DemoBadge />}
                </View>
                <Text style={[typography.caption, { color: colors.ink2 }]}>
                  {a.breed ? `${a.breed} · ` : ''}{tr('profile.tag', { tag: a.tag })}
                </Text>
              </View>
              <View style={styles.badgeDanger}>
                <Text style={[styles.badgeText, a.status === 'ok' && { color: colors.ok }]}>{statusLabel(tr, a.status)}</Text>
              </View>
            </View>

            <View style={styles.grid}>
              <View style={styles.gridItem}>
                <Text style={styles.gridLabel}>{tr('profile.pen')}</Text>
                <Text style={styles.gridVal}>{penName}</Text>
              </View>
              <View style={styles.gridItem}>
                <Text style={styles.gridLabel}>{tr('profile.collar')}</Text>
                <Text style={styles.gridVal}>
                  {a.collarId ? `${a.collarId}${collar ? ` (${connLabel(tr, collar.status)})` : ''}` : tr('common.unbound')}
                </Text>
              </View>
              <View style={styles.gridItem}>
                <Text style={styles.gridLabel}>{tr('profile.coords')}</Text>
                <Text style={styles.gridVal}>
                  {a.lat != null && a.lng != null ? fmt.coord(a.lat, a.lng) : tr('common.noData')}
                </Text>
              </View>
              <View style={styles.gridItem}>
                <Text style={styles.gridLabel}>{tr('profile.pulse')}</Text>
                <Text style={styles.gridVal}>
                  {a.lastHeartRate != null ? tr('profile.bpm', { n: a.lastHeartRate }) : tr('common.noData')}
                </Text>
              </View>
              <View style={styles.gridItem}>
                <Text style={styles.gridLabel}>{tr('profile.link')}</Text>
                <Text style={styles.gridVal}>{fmt.ago(a.lastSeenAt)}</Text>
              </View>
            </View>

            {canEditBoundaries && (
              <TouchableOpacity
                style={styles.btnMap}
               
                disabled={busy}
                accessibilityRole="button"
                onPress={() => navigation.navigate('Steer', { animalIds: [a.id] })}
              >
                <Text style={styles.btnMapText}>{tr('profile.steer')}</Text>
              </TouchableOpacity>
            )}

            {a.collarId && (
              <TouchableOpacity style={styles.btnMap} disabled={busy} onPress={() => assign(null)}>
                <Text style={styles.btnMapText}>{tr('profile.unbind')}</Text>
              </TouchableOpacity>
            )}
          </View>

          {!a.collarId && (
            <View style={styles.panel}>
              <Text style={typography.title2}>{tr('profile.bindTitle')}</Text>
              {bindPanel.kind === 'loading' ? (
                <StateBox loading />
              ) : bindPanel.kind === 'error' ? (
                <StateBox error={collars.error ?? tr('err.generic')} onRetry={collars.reload} />
              ) : bindPanel.kind === 'empty' ? (
                <Text style={[typography.caption, { color: colors.ink2, marginTop: spacing.xs }]}>
                  {tr('profile.noFree')}
                </Text>
              ) : (
                <View style={[styles.triggerList, { marginTop: spacing.sm }]}>
                  {freeCollars.map((c) => (
                    <View key={c.deviceId} style={styles.triggerItem}>
                      <Text style={[styles.triggerTitle, { flex: 1 }]}>{c.deviceId}</Text>
                      <TouchableOpacity
                        style={[styles.triggerActionBtn, bindPanel.disabled && { opacity: 0.5 }]}
                       
                        disabled={busy || bindPanel.disabled}
                        onPress={() => assign(c.deviceId)}
                      >
                        <Text style={styles.triggerActionText}>{tr('profile.bind')}</Text>
                      </TouchableOpacity>
                    </View>
                  ))}
                </View>
              )}
            </View>
          )}

          <View style={styles.panel}>
            <View style={styles.panelHeader}>
              <Text style={typography.title2}>{tr('profile.testTitle')}</Text>
            </View>
            <Text style={[typography.caption, { color: colors.ink2, marginBottom: spacing.md }]}>
              {tr('profile.testHint')}
            </Text>

            {a.collarId ? (
              <View style={styles.triggerList}>
                <View style={styles.triggerItem}>
                  <View style={styles.triggerInfo}>
                    <Text style={styles.triggerTitle}>{tr('profile.speaker')}</Text>
                  </View>
                  <TouchableOpacity style={styles.triggerActionBtn} disabled={busy} onPress={() => sendTest('SPEAKER')}>
                    <Text style={styles.triggerActionText}>{tr('profile.testSpeaker')}</Text>
                  </TouchableOpacity>
                </View>
                <View style={styles.triggerItem}>
                  <View style={styles.triggerInfo}>
                    <Text style={styles.triggerTitle}>{tr('profile.buzzer')}</Text>
                  </View>
                  <TouchableOpacity style={styles.triggerActionBtn} disabled={busy} onPress={() => sendTest('BUZZER')}>
                    <Text style={styles.triggerActionText}>{tr('profile.testBuzzer')}</Text>
                  </TouchableOpacity>
                </View>
                <View style={styles.triggerItem}>
                  <View style={styles.triggerInfo}>
                    <Text style={styles.triggerTitle}>{tr('profile.motor')}</Text>
                  </View>
                  <TouchableOpacity style={styles.triggerActionBtn} disabled={busy} onPress={() => sendTest('VIBRATION')}>
                    <Text style={styles.triggerActionText}>{tr('profile.testVibro')}</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              <Text style={[typography.caption, { color: colors.ink2 }]}>{tr('profile.needBind')}</Text>
            )}
          </View>
        </>
      )}

      {feedback && (
        <View style={[styles.feedbackBox, { marginBottom: spacing.x10 }, feedback.error && { borderLeftColor: colors.signal }]}>
          <Text style={[styles.feedbackText, feedback.error && { color: colors.signal }]}>{txt(feedback.text)}</Text>
        </View>
      )}
      <View style={{ height: spacing.x10 }} />
    </ScrollView>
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

const createStyles = ({ colors, spacing, radius, typography, sizes, sz, fs, lh, hairline, scale }: Theme) =>
  StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.surface0,
    ...columnStyle('list'),
    paddingHorizontal: spacing.lg,
  },
  backButton: {
    marginBottom: spacing.md,
    minHeight: sizes.touch, minWidth: sizes.touch,
    justifyContent: 'center',
  },
  backText: {
    ...typography.body,
    color: colors.primary,
  },
  card: {
    backgroundColor: colors.surface1,
    borderRadius: radius.lg,
    padding: spacing.lg,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    gap: spacing.md,
    marginBottom: spacing.lg,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  badgeDanger: {
    backgroundColor: colors.surface2,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radius.pill,
  },
  badgeText: {
    ...typography.caption,
    color: colors.signal,
    fontWeight: '700',
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  gridItem: {
    width: '48%',
    backgroundColor: colors.surface0,
    padding: spacing.md,
    borderRadius: radius.md,
  },
  gridLabel: {
    ...typography.caption,
    color: colors.ink2,
  },
  gridVal: {
    ...typography.body,
    fontWeight: '600',
    marginTop: sz(2),
  },
  btnMap: {
    ...mainButtonStyle(scale.w), // the main action: up to 320 dp on tablets, full width on phones
    backgroundColor: colors.surface2,
    minHeight: sizes.btn, minWidth: sizes.touch,
    borderRadius: radius.btn,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnMapText: {
    ...typography.bodyL,
    fontSize: fs(14),
    color: colors.ink,
  },
  panel: {
    backgroundColor: colors.surface1,
    borderRadius: radius.lg,
    padding: spacing.lg,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    marginBottom: spacing.x10,
  },
  panelHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.xs,
  },
  badgeOk: {
    backgroundColor: colors.surface2,
    paddingHorizontal: spacing.sm,
    paddingVertical: sz(2),
    borderRadius: radius.pill,
  },
  badgeOkText: {
    ...typography.caption,
    color: colors.ok,
    fontWeight: '700',
  },
  triggerList: {
    gap: spacing.sm,
  },
  triggerItem: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface0,
    borderRadius: radius.md,
    padding: spacing.sm,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    gap: spacing.sm,
  },
  triggerIconBox: {
    width: sz(38),
    height: sz(38),
    borderRadius: radius.sm,
    backgroundColor: colors.surface2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  triggerIconBoxDanger: {
    backgroundColor: colors.surface2White,
  },
  triggerIcon: {
    fontSize: fs(18),
  },
  triggerInfo: {
    flex: 1,
  },
  triggerTitle: {
    ...typography.body,
    fontWeight: '600',
    color: colors.ink,
  },
  triggerSub: {
    ...typography.caption,
    color: colors.ink2,
  },
  triggerActionBtn: {
    minHeight: sizes.btnCompact, minWidth: sizes.touch,
    paddingHorizontal: spacing.md,
    backgroundColor: colors.surface2,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  triggerActionBtnDanger: {
    backgroundColor: colors.signal,
    borderColor: colors.signalPressed,
  },
  triggerActionText: {
    ...typography.caption,
    fontWeight: '600',
    color: colors.ink,
  },
  feedbackBox: {
    marginTop: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.surface2,
    borderLeftWidth: sz(3),
    borderLeftColor: colors.primary,
  },
  feedbackText: {
    ...typography.caption,
    color: colors.primary,
  },
});

