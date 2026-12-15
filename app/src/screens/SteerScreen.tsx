import React, { useEffect, useRef, useState } from 'react';
import { View, Text, FlatList, ScrollView } from 'react-native';
import { CheckCircle } from 'phosphor-react-native/lib/module/icons/CheckCircle';
import { Warning } from 'phosphor-react-native/lib/module/icons/Warning';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { api } from '../services/api';
import { errorText } from '../services/errors';
import { useLoad } from '../state/useLoad';
import { useSession } from '../state/session';
import { StateBox } from '../components';
import { Banner, Button, CheckboxMark, Chip, Divider, EmptyState, ListRow, RadioMark, Steps, TopBar } from '../ui';
import { ArrowsLeftRight } from 'phosphor-react-native/lib/module/icons/ArrowsLeftRight';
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
import { columnStyle } from '../navigation/layout';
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
  const { colors, typography } = t;
  const topPad = useTopPad(0);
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

  /** one screen of the flow: the top bar with the back arrow, the content, the bottom bar with the actions */
  const screen = (title: string, content: React.ReactNode, footer?: React.ReactNode, step?: 1 | 2 | 3) => (
    <View style={{ flex: 1, backgroundColor: colors.surface0, paddingTop: topPad, ...columnStyle('list') }}>
      <TopBar title={title} onBack={back} />
      {step ? (
        <>
          <Steps total={3} current={step} label={tr('steer.stepOf', { n: step })} />
          <Text style={[typography.bodySm, { color: colors.ink2, paddingHorizontal: 16, paddingTop: 16 }]}>{tr('steer.stepOf', { n: step })}</Text>
          <Text accessibilityRole="header" style={[typography.title1, { paddingHorizontal: 16, paddingBottom: 8 }]}>
            {step === 1 ? tr('steer.who') : step === 2 ? tr('steer.where') : tr('steer.review')}
          </Text>
        </>
      ) : null}
      {content}
      {footer ? <View style={{ paddingHorizontal: 16, paddingVertical: 12, rowGap: 8, borderTopWidth: 1, borderTopColor: colors.borderSubtle }}>{footer}</View> : null}
    </View>
  );
  /** a note in a result or a review: an icon, a first line in words, the details under it. Not a card, no coloured stripe. */
  const note = (key: string, icon: React.ReactNode, head: string, body?: string, extra?: React.ReactNode) => (
    <View key={key} style={{ flexDirection: 'row', columnGap: 16, paddingHorizontal: 16, paddingVertical: 12 }}>
      {icon}
      <View style={{ flex: 1, minWidth: 0, rowGap: 4 }}>
        <Text style={[typography.bodyL, { fontWeight: '500' }]}>{head}</Text>
        {body ? <Text style={[typography.body, { color: colors.ink2 }]}>{body}</Text> : null}
        {extra}
      </View>
    </View>
  );
  const warn = <Warning size={24} color={colors.warning} weight="regular" />;
  const okMark = <CheckCircle size={24} color={colors.ok} weight="regular" />;

  // --- gates: no right, loading, error, nothing to move ---
  if (!canEditBoundaries) {
    return screen(tr('steer.title'), <EmptyState icon={ArrowsLeftRight} title={tr('steer.title')} text={tr('steer.noRight')} />);
  }
  if (loadingAny || loadError) {
    return screen(tr('steer.title'), <StateBox loading={loadingAny} error={loadError} onRetry={reloadAll} />);
  }
  if (step !== 'result' && (herd.length === 0 || penList.length === 0)) {
    return screen(tr('steer.title'), <EmptyState icon={ArrowsLeftRight} title={tr('steer.title')} text={penList.length === 0 ? tr('steer.emptyNoPens') : tr('steer.emptyNoAnimals')} />);
  }

  // --- result ---
  if (step === 'result' && result) {
    const plan = planUndo(result.sent);
    const offlineNames = namesOf(result.skippedOffline, herd);
    const undoOfflineNames = namesOf(undo?.skippedOffline ?? [], herd);
    const canUndo = !!undo && !undo.finished && undo.pending.length > 0;
    const quiet = (text: string) => <Text key={text} style={[typography.bodySm, { color: colors.ink2, paddingHorizontal: 16, paddingVertical: 8 }]}>{text}</Text>;
    return screen(
      tr('steer.title'),
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 24 }}>
        {note('moved', okMark, tr('steer.moved', { animals: animalsWord(tr, result.sent.length), pen: penName(result.targetPenId) }), tr('steer.savedNote'))}
        {result.alreadyThere > 0 ? quiet(tr('steer.alreadyThere', { animals: animalsWord(tr, result.alreadyThere) })) : null}
        {offlineNames.length > 0 ? note('offline', warn, tr('steer.offlineNow', { n: offlineNames.length }), tr('steer.offlineNames', { names: offlineNames.join(', ') })) : null}
        {result.error ? (
          <>
            <Banner
              kind="danger"
              text={`${tr('steer.partFailed', { animals: animalsWord(tr, result.failed.reduce((n, g) => n + g.animalIds.length, 0)) })}. ${errorText(result.error.e, tr)}`}
              actionLabel={tr('steer.retryThem')}
              onAction={busy ? undefined : retryFailed}
            />
          </>
        ) : null}
        {undo?.finished
          ? note('undone', okMark, tr('steer.undone', { animals: animalsWord(tr, undo.done) }), tr('steer.undoneNote'), undoOfflineNames.length > 0 ? <Text style={[typography.body, { color: colors.ink2 }]}>{tr('steer.undoOffline', { names: undoOfflineNames.join(', ') })}</Text> : null)
          : null}
        {undo?.error ? <Banner kind="danger" text={tr('steer.undoPartial', { error: errorText(undo.error.e, tr), animals: animalsWord(tr, undo.done) })} /> : null}
        {plan.unreturnable.length > 0 && !undo?.finished ? quiet(plan.groups.length === 0 ? tr('steer.noUndoAll') : tr('steer.noUndoSome', { animals: animalsWord(tr, plan.unreturnable.length) })) : null}
        {plan.unreturnable.length > 0 && undo?.finished ? quiet(tr('steer.noUndoDone', { animals: animalsWord(tr, plan.unreturnable.length) })) : null}
      </ScrollView>,
      <>
        <Button testID="steer-done" block label={tr('steer.done')} disabled={busy} onPress={finish} />
        {canUndo ? <Button variant="outlined" block label={undo!.error ? tr('steer.retryUndo') : tr('steer.undo')} loading={busy} disabled={busy} onPress={goBack} /> : null}
      </>,
    );
  }

  // --- step 1: who ---
  if (step === 1) {
    const filters: [string, string][] = [['all', tr('steer.filterAll')], ...penList.map((p): [string, string] => [p.id, p.name]), ['none', tr('steer.noPen')]];
    return screen(
      tr('steer.title'),
      <>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 0 }} contentContainerStyle={{ columnGap: 8, paddingHorizontal: 16, paddingVertical: 8, minHeight: 56 }}>
          {filters.map(([key, label]) => (
            <Chip key={key} selected={penFilter === key} onPress={() => setPenFilter(key)} label={label} />
          ))}
        </ScrollView>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 4 }}>
          <Button variant="text" label={penFilter === 'all' ? tr('steer.selectHerd') : tr('steer.selectShown')} onPress={() => setSelected((s) => addIds(s, visible.map((a) => a.id)))} />
          <Button variant="text" label={tr('steer.clear')} disabled={selected.length === 0} onPress={() => setSelected([])} />
        </View>
        <FlatList
          style={{ flex: 1 }}
          data={visible}
          keyExtractor={(a) => a.id}
          ItemSeparatorComponent={() => <Divider inset={56} />}
          ListEmptyComponent={<Text style={[typography.body, { color: colors.ink2, padding: 16 }]}>{tr('steer.penEmpty')}</Text>}
          renderItem={({ item }) => {
            const on = selected.includes(item.id);
            return (
              <ListRow
                leading={<CheckboxMark checked={on} />}
                accessibilityRole="checkbox"
                accessibilityLabel={`${item.name}, ${tr('herd.rowSub', { tag: item.tag, pen: penName(item.penId) })}`}
                accessibilityState={{ checked: on }}
                onPress={() => setSelected((s) => toggleId(s, item.id))}
              >
                <Text style={[typography.bodyL, { fontWeight: '500' }]}>{item.name}</Text>
                <Text style={[typography.bodySm, typography.tabular, { color: colors.ink2 }]}>{tr('herd.rowSub', { tag: item.tag, pen: penName(item.penId) })}</Text>
              </ListRow>
            );
          }}
        />
      </>,
      <>
        <Text accessibilityLiveRegion="polite" style={[typography.bodySm, { color: colors.ink2 }]}>
          {moving.length === 0 ? tr('steer.selectOne', { n: 0 }) : tr('steer.selected', { n: moving.length })}
        </Text>
        <Button testID="steer-next" block label={tr('steer.next')} disabled={moving.length === 0} onPress={() => setStep(2)} />
      </>,
      1,
    );
  }

  // --- step 2: where ---
  if (step === 2) {
    return screen(
      tr('steer.title'),
      <ScrollView style={{ flex: 1 }} accessibilityRole="radiogroup">
        {penList.map((p, i) => {
          const on = target === p.id;
          return (
            <View key={p.id}>
              {i > 0 ? <Divider inset={56} /> : null}
              <ListRow
                leading={<RadioMark checked={on} />}
                accessibilityRole="radio"
                accessibilityLabel={`${p.name}, ${tr('steer.nowInPen', { n: p.animalsCount })}`}
                accessibilityState={{ checked: on, selected: on }}
                onPress={() => setTarget(p.id)}
              >
                <Text style={[typography.bodyL, { fontWeight: '500' }]}>{p.name}</Text>
                <Text style={[typography.bodySm, { color: colors.ink2 }]}>{tr('steer.nowInPen', { n: p.animalsCount })}</Text>
              </ListRow>
            </View>
          );
        })}
      </ScrollView>,
      <>
        {!target ? <Text style={[typography.bodySm, { color: colors.ink2 }]}>{tr('steer.pickPen')}</Text> : null}
        <Button testID="steer-next" block label={tr('steer.next')} disabled={!target} onPress={() => setStep(3)} />
      </>,
      2,
    );
  }

  // --- step 3: review ---
  return screen(
    tr('steer.title'),
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 24 }}>
      {toMove.length > 0 ? (
        <Text style={[typography.title2, { paddingHorizontal: 16, paddingVertical: 8 }]}>
          {tr('steer.summary', { animals: animalsWord(tr, toMove.length), sources: describeSources(tr, toMove, (id) => penName(id)), pen: targetName })}
        </Text>
      ) : (
        <Text style={[typography.body, { color: colors.ink2, paddingHorizontal: 16, paddingVertical: 8 }]}>{tr('steer.allThere', { pen: targetName })}</Text>
      )}
      {alreadyThere > 0 && toMove.length > 0 ? (
        <Text style={[typography.bodySm, { color: colors.ink2, paddingHorizontal: 16, paddingVertical: 8 }]}>{tr('steer.someThere', { animals: animalsWord(tr, alreadyThere), pen: targetName })}</Text>
      ) : null}
      {knownOffline.length > 0 ? note('offline', warn, tr('steer.knownOffline', { n: knownOffline.length }), tr('steer.knownOfflineNote', { names: knownOffline.map((a) => a.name).join(', ') })) : null}
      {error ? <Banner kind="danger" text={tr('steer.failedRetry', { error: errorText(error.e, tr) })} /> : null}
    </ScrollView>,
    <Button testID="steer-start" block label={tr('steer.start')} icon={ArrowsLeftRight} disabled={busy || toMove.length === 0} loading={busy} onPress={start} />,
    3,
  );
};
