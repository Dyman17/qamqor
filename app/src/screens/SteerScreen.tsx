import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, FlatList, TouchableOpacity, ScrollView, ActivityIndicator } from 'react-native';
import { ArrowLeft } from 'phosphor-react-native/lib/module/icons/ArrowLeft';
import { CheckSquare } from 'phosphor-react-native/lib/module/icons/CheckSquare';
import { Square } from 'phosphor-react-native/lib/module/icons/Square';
import { CheckCircle } from 'phosphor-react-native/lib/module/icons/CheckCircle';
import { WarningCircle } from 'phosphor-react-native/lib/module/icons/WarningCircle';
import { useTheme, Theme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { api } from '../services/api';
import { errorText } from '../services/errors';
import { useLoad } from '../state/useLoad';
import { useSession } from '../state/session';
import { StateBox } from '../components';
import {
  SteerGroup,
  addIds,
  animalsWord,
  describeSources,
  namesOf,
  planForward,
  planUndo,
  runGroups,
  selectedAnimals,
  splitByTarget,
  summarizeRuns,
  toggleId,
} from './steerLogic';
import { useTopPad } from '../state/useTopPad';
import { columnStyle, mainButtonStyle } from '../navigation/layout';
import { steerBack } from '../navigation/backLevels';
import { useHardwareBack } from '../state/useHardwareBack';

type Step = 1 | 2 | 3 | 'result';
type PenFilter = 'all' | 'none' | string;

/** A failed call kept raw and worded at render, so a language switch re-words it. */
interface Failure {
  e: unknown;
}

interface Result {
  /** animals the server accepted, with the pen they came from (for "Вернуть обратно") */
  sent: { id: string; name: string; penId: string | null }[];
  targetPenId: string;
  skippedOffline: string[];
  alreadyThere: number;
  failed: SteerGroup[];
  error: Failure | null;
}

interface Undo {
  pending: SteerGroup[];
  done: number;
  skippedOffline: string[];
  error: Failure | null;
  finished: boolean;
}

export const SteerScreen: React.FC<{ route: any; navigation: any }> = ({ route, navigation }) => {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { colors, spacing, typography, hit, fs } = t;
  const styles = useMemo(() => createStyles(t), [t]);
  const topPad = useTopPad();
  const { canEditBoundaries } = useSession();

  const animals = useLoad(() => api.getAnimals());
  const pens = useLoad(() => api.getGeofences());
  const herd = animals.data ?? [];
  const penList = pens.data ?? [];

  const [step, setStep] = useState<Step>(1);
  const [selected, setSelected] = useState<string[]>(() => (route?.params?.animalIds as string[] | undefined) ?? []);
  const [penFilter, setPenFilter] = useState<PenFilter>('all');
  const [target, setTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [undo, setUndo] = useState<Undo | null>(null);
  // the same screen opened for other animals (new route params) starts over: no stale selection, step, target or result
  const idsKey = ((route?.params?.animalIds as string[] | undefined) ?? []).join(',');
  const firstIds = useRef(idsKey);
  const epoch = useRef(0);
  useEffect(() => {
    if (firstIds.current === idsKey) return;
    firstIds.current = idsKey;
    epoch.current++; // an answer of the old selection is dropped
    inFlight.current = false;
    setBusy(false);
    setStep(1);
    setSelected(idsKey ? idsKey.split(',') : []);
    setPenFilter('all');
    setTarget(null);
    setError(null);
    setResult(null);
    setUndo(null);
  }, [idsKey]);
  const inFlight = useRef(false); // a state flag alone lets a fast second tap through
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const penName = (id: string | null) => (id ? penList.find((p) => p.id === id)?.name ?? tr('pen.default') : tr('steer.noPen'));
  const moving = selectedAnimals(herd, selected);
  const targetName = target ? penName(target) : '';
  const visible = herd.filter((a) => (penFilter === 'all' ? true : penFilter === 'none' ? a.penId === null : a.penId === penFilter));
  const { toMove, alreadyThere } = target ? splitByTarget(moving, target) : { toMove: [], alreadyThere: 0 };
  const knownOffline = toMove.filter((a) => a.status === 'offline');

  const loadingAny = (animals.loading && !animals.data) || (pens.loading && !pens.data);
  const loadError = animals.error || pens.error;
  const reloadAll = () => {
    animals.reload();
    pens.reload();
  };

  const forward = async (groups: SteerGroup[], base: Result | null, candidates: { id: string; name: string; penId: string | null }[]) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const ep = epoch.current;
    const runs = await runGroups(groups, (g) => api.steerAnimals(g.animalIds, g.targetPenId));
    if (ep !== epoch.current) return;
    inFlight.current = false;
    if (!alive.current) return;
    setBusy(false);
    const sum = summarizeRuns(runs);
    const failedIds = new Set(sum.failedGroups.flatMap((g) => g.animalIds));
    const okIds = new Set(runs.filter((r) => r.res).flatMap((r) => r.group.animalIds));
    if (okIds.size === 0) {
      // nothing was changed: stay on the review step and let the user retry
      if (base) setResult({ ...base, error: { e: sum.firstError } });
      else setError({ e: sum.firstError });
      return;
    }
    const sent = [...(base?.sent ?? []), ...candidates.filter((a) => okIds.has(a.id) && !failedIds.has(a.id))];
    setResult({
      sent,
      targetPenId: groups[0].targetPenId,
      skippedOffline: [...(base?.skippedOffline ?? []), ...sum.skippedOffline],
      alreadyThere: base?.alreadyThere ?? alreadyThere,
      failed: sum.failedGroups,
      error: sum.failedGroups.length ? { e: sum.firstError } : null,
    });
    // the way back covers everything accepted so far, unless a return has already started
    setUndo((u) => (u && (u.done > 0 || u.finished) ? u : { pending: planUndo(sent).groups, done: 0, skippedOffline: [], error: null, finished: false }));
    setStep('result');
  };

  const start = () => {
    if (!target || toMove.length === 0) return;
    forward(planForward(toMove, target), null, toMove);
  };
  const retryFailed = () => {
    if (!result) return;
    const ids = new Set(result.failed.flatMap((g) => g.animalIds));
    forward(result.failed, result, herd.filter((a) => ids.has(a.id)));
  };

  const goBack = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setUndo((u) => u && { ...u, error: null });
    const pending = undo?.pending ?? [];
    const ep = epoch.current;
    const runs = await runGroups(pending, (g) => api.steerAnimals(g.animalIds, g.targetPenId));
    if (ep !== epoch.current) return;
    inFlight.current = false;
    if (!alive.current) return;
    setBusy(false);
    const sum = summarizeRuns(runs);
    setUndo((u) =>
      u && {
        pending: sum.failedGroups,
        done: u.done + sum.updated,
        skippedOffline: [...u.skippedOffline, ...sum.skippedOffline],
        error: sum.failedGroups.length ? { e: sum.firstError } : null,
        finished: sum.failedGroups.length === 0,
      },
    );
  };

  const finish = () => navigation.goBack();
  // Android back: one step first (the same as the on-screen Back), leave from step 1 and from the result
  useHardwareBack(navigation, () => {
    const d = steerBack(step, busy);
    if (d === 'leave') return false;
    if (d === 'toStep2') setStep(2);
    else if (d === 'toStep1') setStep(1);
    return true;
  });
  const back = () => {
    if (busy) return;
    if (step === 2) setStep(1);
    else if (step === 3) setStep(2);
    else navigation.goBack();
  };

  const check = (on: boolean) =>
    on ? <CheckSquare color={colors.primary} size={fs(26)} weight="fill" /> : <Square color={colors.ink3} size={fs(26)} weight="regular" />;

  const Button: React.FC<{ label: string; onPress: () => void; disabled?: boolean; secondary?: boolean; loading?: boolean }> = ({ label, onPress, disabled, secondary, loading }) => (
    <TouchableOpacity
      style={[styles.btn, secondary ? styles.btnSecondary : styles.btnPrimary, disabled && styles.btnDisabled]}
      onPress={onPress}
      disabled={disabled}
     
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
    >
      {loading ? <ActivityIndicator color={secondary ? colors.primary : colors.onPrimary} /> : (
        <Text style={[styles.btnText, secondary && { color: colors.primary }, disabled && { color: colors.disabledText }]}>{label}</Text>
      )}
    </TouchableOpacity>
  );

  const header = (title: string, indicator?: string) => (
    <View style={styles.header}>
      <TouchableOpacity style={styles.backButton} onPress={back} disabled={busy} accessibilityRole="button" accessibilityLabel={tr('common.back')}>
        <ArrowLeft color={colors.primary} size={fs(22)} weight="regular" />
      </TouchableOpacity>
      <View style={{ flex: 1 }}>
        {indicator ? <Text style={[typography.caption, { color: colors.ink2 }]}>{indicator}</Text> : null}
        <Text style={typography.title1}>{title}</Text>
      </View>
    </View>
  );

  // --- gates: no right, loading, error, nothing to move ---
  if (!canEditBoundaries) {
    return (
      <View style={[styles.container, { paddingTop: topPad }]}>
        {header(tr('steer.title'))}
        <Text style={[typography.body, { color: colors.ink2 }]}>{tr('steer.noRight')}</Text>
      </View>
    );
  }
  if (loadingAny || loadError) {
    return (
      <View style={[styles.container, { paddingTop: topPad }]}>
        {header(tr('steer.title'))}
        <StateBox loading={loadingAny} error={loadError} onRetry={reloadAll} />
      </View>
    );
  }
  if (step !== 'result' && (herd.length === 0 || penList.length === 0)) {
    return (
      <View style={[styles.container, { paddingTop: topPad }]}>
        {header(tr('steer.title'))}
        <StateBox
          empty={penList.length === 0 ? tr('steer.emptyNoPens') : tr('steer.emptyNoAnimals')}
        />
      </View>
    );
  }

  // --- result ---
  if (step === 'result' && result) {
    const plan = planUndo(result.sent);
    const offlineNames = namesOf(result.skippedOffline, herd);
    const undoOfflineNames = namesOf(undo?.skippedOffline ?? [], herd);
    const canUndo = !!undo && !undo.finished && undo.pending.length > 0;
    return (
      <View style={[styles.container, { paddingTop: topPad }]}>
        <ScrollView contentContainerStyle={styles.body}>
          <View style={styles.resultHead}>
            <CheckCircle color={colors.ok} size={fs(32)} weight="fill" />
            <Text style={[typography.title1, { flexShrink: 1 }]}>
              {tr('steer.moved', { animals: animalsWord(tr, result.sent.length), pen: penName(result.targetPenId) })}
            </Text>
          </View>
          <Text style={[typography.body, { color: colors.ink2 }]}>
            {tr('steer.savedNote')}
          </Text>
          {result.alreadyThere > 0 && (
            <Text style={[typography.caption, { color: colors.ink2 }]}>
              {tr('steer.alreadyThere', { animals: animalsWord(tr, result.alreadyThere) })}
            </Text>
          )}
          {offlineNames.length > 0 && (
            <View style={styles.note}>
              <Text style={[typography.bodyL, { color: colors.warning }]}>{tr('steer.offlineNow', { n: offlineNames.length })}</Text>
              <Text style={[typography.body, { color: colors.ink2 }]}>
                {tr('steer.offlineNames', { names: offlineNames.join(', ') })}
              </Text>
            </View>
          )}
          {result.error && (
            <View style={[styles.note, { borderLeftColor: colors.signal }]}>
              <Text style={[typography.bodyL, { color: colors.signal }]}>
                {tr('steer.partFailed', { animals: animalsWord(tr, result.failed.reduce((n, g) => n + g.animalIds.length, 0)) })}
              </Text>
              <Text style={[typography.body, { color: colors.ink2 }]}>{errorText(result.error.e, tr)}</Text>
              <Button label={tr('steer.retryThem')} onPress={retryFailed} disabled={busy} loading={busy} secondary />
            </View>
          )}

          {undo?.finished && (
            <View style={styles.note}>
              <Text style={[typography.bodyL, { color: colors.ok }]}>{tr('steer.undone', { animals: animalsWord(tr, undo.done) })}</Text>
              <Text style={[typography.body, { color: colors.ink2 }]}>{tr('steer.undoneNote')}</Text>
              {undoOfflineNames.length > 0 && (
                <Text style={[typography.body, { color: colors.ink2 }]}>
                  {tr('steer.undoOffline', { names: undoOfflineNames.join(', ') })}
                </Text>
              )}
            </View>
          )}
          {undo?.error && (
            <View style={[styles.note, { borderLeftColor: colors.signal }]}>
              <WarningCircle color={colors.signal} size={fs(20)} weight="fill" />
              <Text style={[typography.body, { color: colors.signal }]}>
                {tr('steer.undoPartial', { error: errorText(undo.error.e, tr), animals: animalsWord(tr, undo.done) })}
              </Text>
            </View>
          )}
          {plan.unreturnable.length > 0 && !undo?.finished && (
            <Text style={[typography.caption, { color: colors.ink2 }]}>
              {plan.groups.length === 0
                ? tr('steer.noUndoAll')
                : tr('steer.noUndoSome', { animals: animalsWord(tr, plan.unreturnable.length) })}
            </Text>
          )}
          {plan.unreturnable.length > 0 && undo?.finished && (
            <Text style={[typography.caption, { color: colors.ink2 }]}>
              {tr('steer.noUndoDone', { animals: animalsWord(tr, plan.unreturnable.length) })}
            </Text>
          )}
        </ScrollView>
        <View style={styles.footer}>
          {canUndo && (
            <Button
              label={undo!.error ? tr('steer.retryUndo') : tr('steer.undo')}
              onPress={goBack}
              disabled={busy}
              loading={busy}
              secondary
            />
          )}
          <Button label={tr('steer.done')} onPress={finish} disabled={busy} />
        </View>
      </View>
    );
  }

  // --- step 1: who ---
  if (step === 1) {
    return (
      <View style={[styles.container, { paddingTop: topPad }]}>
        {header(tr('steer.who'), tr('steer.stepOf', { n: 1 }))}
        <View style={{ marginBottom: spacing.sm }}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
            {([['all', tr('steer.filterAll')], ...penList.map((p) => [p.id, p.name]), ['none', tr('steer.noPen')]] as [string, string][]).map(([key, label]) => (
              <TouchableOpacity
                key={key}
                style={[styles.chip, penFilter === key && styles.chipActive]}
               
                onPress={() => setPenFilter(key)}
                accessibilityRole="button"
                accessibilityState={{ selected: penFilter === key }}
              >
                <Text style={[styles.chipText, penFilter === key && styles.chipTextActive]} numberOfLines={1}>{label}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>
        <View style={styles.toolRow}>
          <TouchableOpacity style={styles.toolBtn} onPress={() => setSelected((s) => addIds(s, visible.map((a) => a.id)))} accessibilityRole="button">
            <Text style={styles.toolBtnText}>{penFilter === 'all' ? tr('steer.selectHerd') : tr('steer.selectShown')}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.toolBtn} onPress={() => setSelected([])} disabled={selected.length === 0} accessibilityRole="button">
            <Text style={[styles.toolBtnText, selected.length === 0 && { color: colors.disabledText }]}>{tr('steer.clear')}</Text>
          </TouchableOpacity>
        </View>
        <FlatList
          style={{ flex: 1 }}
          data={visible}
          keyExtractor={(a) => a.id}
          ListEmptyComponent={<Text style={[typography.body, { color: colors.ink2, textAlign: 'center', padding: spacing.lg }]}>{tr('steer.penEmpty')}</Text>}
          renderItem={({ item }) => {
            const on = selected.includes(item.id);
            return (
              <TouchableOpacity
                style={[styles.row, on && styles.rowOn]}
                onPress={() => setSelected((s) => toggleId(s, item.id))}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
              >
                {check(on)}
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={typography.bodyL} numberOfLines={1}>{item.name}</Text>
                  <Text style={[typography.caption, { color: colors.ink2 }]} numberOfLines={1}>{tr('herd.rowSub', { tag: item.tag, pen: penName(item.penId) })}</Text>
                </View>
              </TouchableOpacity>
            );
          }}
        />
        <View style={styles.footer}>
          <Text style={[typography.caption, { color: colors.ink2 }]}>
            {moving.length === 0 ? tr('steer.selectOne', { n: 0 }) : tr('steer.selected', { n: moving.length })}
          </Text>
          <Button label={tr('steer.next')} onPress={() => setStep(2)} disabled={moving.length === 0} />
        </View>
      </View>
    );
  }

  // --- step 2: where ---
  if (step === 2) {
    return (
      <View style={[styles.container, { paddingTop: topPad }]}>
        {header(tr('steer.where'), tr('steer.stepOf', { n: 2 }))}
        <ScrollView contentContainerStyle={styles.body}>
          {penList.map((p) => {
            const on = target === p.id;
            return (
              <TouchableOpacity
                key={p.id}
                style={[styles.row, on && styles.rowOn]}
                onPress={() => setTarget(p.id)}
                accessibilityRole="radio"
                accessibilityState={{ selected: on }}
              >
                <View style={[styles.swatch, { backgroundColor: p.color }]} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={typography.bodyL} numberOfLines={1}>{p.name}</Text>
                  <Text style={[typography.caption, { color: colors.ink2 }]}>{tr('steer.nowInPen', { n: p.animalsCount })}</Text>
                </View>
                {on && <CheckCircle color={colors.primary} size={fs(24)} weight="fill" />}
              </TouchableOpacity>
            );
          })}
        </ScrollView>
        <View style={styles.footer}>
          {!target && <Text style={[typography.caption, { color: colors.ink2 }]}>{tr('steer.pickPen')}</Text>}
          <Button label={tr('steer.next')} onPress={() => setStep(3)} disabled={!target} />
          <Button label={tr('common.back')} onPress={() => setStep(1)} secondary />
        </View>
      </View>
    );
  }

  // --- step 3: review ---
  return (
    <View style={[styles.container, { paddingTop: topPad }]}>
      {header(tr('steer.review'), tr('steer.stepOf', { n: 3 }))}
      <ScrollView contentContainerStyle={styles.body}>
        {toMove.length > 0 ? (
          <Text style={typography.title2}>
            {tr('steer.summary', { animals: animalsWord(tr, toMove.length), sources: describeSources(tr, toMove, (id) => penName(id)), pen: targetName })}
          </Text>
        ) : (
          <Text style={[typography.body, { color: colors.ink2 }]}>
            {tr('steer.allThere', { pen: targetName })}
          </Text>
        )}
        {alreadyThere > 0 && toMove.length > 0 && (
          <Text style={[typography.caption, { color: colors.ink2 }]}>
            {tr('steer.someThere', { animals: animalsWord(tr, alreadyThere), pen: targetName })}
          </Text>
        )}
        {knownOffline.length > 0 && (
          <View style={styles.note}>
            <Text style={[typography.bodyL, { color: colors.warning }]}>{tr('steer.knownOffline', { n: knownOffline.length })}</Text>
            <Text style={[typography.body, { color: colors.ink2 }]}>
              {tr('steer.knownOfflineNote', { names: knownOffline.map((a) => a.name).join(', ') })}
            </Text>
          </View>
        )}
        {error && (
          <View style={[styles.note, { borderLeftColor: colors.signal }]}>
            <Text style={[typography.body, { color: colors.signal }]}>{tr('steer.failedRetry', { error: errorText(error.e, tr) })}</Text>
          </View>
        )}
      </ScrollView>
      <View style={styles.footer}>
        <Button label={tr('steer.start')} onPress={start} disabled={busy || toMove.length === 0} loading={busy} />
        <Button label={tr('common.back')} onPress={() => setStep(2)} disabled={busy} secondary />
      </View>
    </View>
  );
};

const createStyles = ({ colors, spacing, radius, typography, sizes, sz, scale }: Theme) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.surface0, ...columnStyle('list'), paddingHorizontal: spacing.lg },
    header: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginBottom: spacing.md },
    backButton: { width: sizes.touch, height: sizes.touch, alignItems: 'center', justifyContent: 'center' },
    body: { gap: spacing.md, paddingBottom: spacing.lg },
    footer: { gap: spacing.sm, paddingTop: spacing.md, paddingBottom: spacing.lg },
    chipRow: { flexDirection: 'row', gap: spacing.sm },
    chip: { paddingHorizontal: spacing.md, minHeight: sizes.btnCompact, minWidth: sizes.touch, justifyContent: 'center', borderRadius: radius.pill, backgroundColor: colors.surface1, maxWidth: sz(200) },
    chipActive: { backgroundColor: colors.primary },
    chipText: { ...typography.caption, color: colors.ink2 },
    chipTextActive: { color: colors.onPrimary, fontWeight: '700' },
    toolRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md, marginBottom: spacing.sm },
    toolBtn: { minHeight: sizes.btnCompact, minWidth: sizes.touch, justifyContent: 'center' },
    toolBtnText: { ...typography.bodyL, color: colors.primary },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      backgroundColor: colors.surface1,
      borderRadius: radius.md,
      padding: spacing.md,
      minHeight: sizes.touch, minWidth: sizes.touch,
      marginBottom: spacing.sm,
      borderWidth: 1,
      borderColor: colors.borderSubtle,
    },
    rowOn: { borderColor: colors.primary, borderWidth: 2 },
    swatch: { width: sz(16), height: sz(16), borderRadius: sz(8), borderWidth: 1, borderColor: colors.line },
    btn: { ...mainButtonStyle(scale.w), minHeight: sizes.btnSm, minWidth: sizes.touch, borderRadius: radius.btn, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.lg },
    btnPrimary: { backgroundColor: colors.primary },
    btnSecondary: { backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.line },
    btnDisabled: { backgroundColor: colors.surface1, borderColor: colors.borderSubtle },
    btnText: { ...typography.bodyL, color: colors.onPrimary, fontWeight: '700', textAlign: 'center' },
    resultHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    note: { backgroundColor: colors.surface1, borderRadius: radius.md, borderLeftWidth: 4, borderLeftColor: colors.warning, padding: spacing.md, gap: spacing.sm },
  });
