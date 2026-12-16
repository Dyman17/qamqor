// The fence editor (next.md section 1). One screen with steps: draw (map + crosshair), list, coordinates, review, conflict.
// All the rules are in src/fence/* (pure, tested); this file connects them to the map, the server and the draft on the device.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, Text, View, useWindowDimensions } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Polygon } from 'phosphor-react-native/lib/module/icons/Polygon';
import { Crosshair } from 'phosphor-react-native/lib/module/icons/Crosshair';
import { Plus } from 'phosphor-react-native/lib/module/icons/Plus';
import { TrashIcon as Trash } from 'phosphor-react-native/lib/module/icons/Trash';
import { X } from 'phosphor-react-native/lib/module/icons/X';
import { ArrowLeft } from 'phosphor-react-native/lib/module/icons/ArrowLeft';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../theme/scale';
import { useI18n } from '../../i18n/provider';
import { useSession } from '../../state/session';
import { useHardwareBack } from '../../state/useHardwareBack';
import { leaveNotice } from '../../state/notice';
import { api } from '../../services/api';
import { Banner, Button, Divider, EmptyState, Field, IconButton, LabelValueRow, Skeleton, Touch } from '../../ui';
import { LazyFenceMap } from '../../map/LazyFenceMap';
import type { FenceMapHandle } from '../../map/fenceMapTypes';
import { FenceCanvas } from '../../map/FenceCanvas';
import { PointList, coordsText, fmtCoord } from './PointList';
import { UndoPlate, ZoomColumn } from './MapControls';
import { addPoint, beginDrag, canRedo, canUndo, createEditor, deleteSelected, dragTo, endDrag, cancelDrag, insertOnEdge, redo, select, undo, type EditResult, type EditorState } from '../../fence/editor';
import { COLLAR_MAX_VERTICES, nearestEdge, overlappingFences, uselessPoint, type Pt } from '../../fence/geometry';
import { editorStatus, coordError } from '../../fence/status';
import { measureTexts } from '../../fence/measure';
import { animalsOutside } from '../../fence/outside';
import { createDraftStore, draftStatus, type Draft, type KV } from '../../fence/draft';
import { classifySave, conflictPlan, createBody, newOperationId, openRingOf, parseCoord, patchBody, sameShape, type PenFromServer, type SaveFailure } from '../../fence/save';
import type { Animal, GeofencePen } from '../../types';

const kv: KV = {
  get: (k) => AsyncStorage.getItem(k),
  set: (k, v) => AsyncStorage.setItem(k, v),
  remove: (k) => AsyncStorage.removeItem(k),
};

type Step = 'draw' | 'list' | 'coords' | 'review' | 'conflict';
type Phase = 'loading' | 'failed' | 'ready';
type Fail = SaveFailure['kind'] | 'draftLost';

interface Base {
  editToken: string | null;
  ring: Pt[] | null;
}

const KNOWN = ['ok', 'warning', 'danger', 'offline'];

export const FenceEditorScreen: React.FC<{ route: any; navigation: any }> = ({ route, navigation }) => {
  const { canEditBoundaries } = useSession();
  const { colors } = useTheme();
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  if (!canEditBoundaries) {
    return (
      <View testID="fe-noright" style={{ flex: 1, backgroundColor: colors.surface0, paddingTop: insets.top }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 64, paddingLeft: 4 }}>
          <IconButton icon={ArrowLeft} label={t('common.back')} onPress={() => navigation.goBack()} color={colors.ink} testID="fe-noright-back" />
        </View>
        <EmptyState icon={Polygon} title={t('fe.noRight')} />
      </View>
    );
  }
  return <Editor route={route} navigation={navigation} />;
};

const Editor: React.FC<{ route: any; navigation: any }> = ({ route, navigation }) => {
  const initialPenId: string | null = route?.params?.penId ?? null;
  const { colors, typography, radius } = useTheme();
  const { t, fmt } = useI18n();
  const { user, farmId } = useSession();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const wide = width >= 840;

  // ---- what is loaded --------------------------------------------------------------------------------------
  const [phase, setPhase] = useState<Phase>('loading');
  const [attempt, setAttempt] = useState(0);
  const [penId, setPenId] = useState<string | null>(initialPenId);
  const [penName, setPenName] = useState('');
  const [others, setOthers] = useState<{ name: string; ring: Pt[] }[]>([]);
  const [animals, setAnimals] = useState<Animal[] | null>(null);
  const [serverRing, setServerRing] = useState<Pt[] | null>(null);
  const [base, setBase] = useState<Base>({ editToken: null, ring: null });

  // ---- the work ---------------------------------------------------------------------------------------------
  const [ed, setEd] = useState<EditorState>(() => createEditor([], false));
  const edRef = useRef(ed);
  edRef.current = ed;
  const [name, setName] = useState('');
  const [opId, setOpId] = useState<string | null>(null);
  const [step, setStep] = useState<Step>('draw');
  const [center, setCenter] = useState<Pt | null>(null);
  const [coordsFor, setCoordsFor] = useState<{ mode: 'edit' | 'new' | 'after'; index: number } | null>(null);
  const [latText, setLatText] = useState('');
  const [lngText, setLngText] = useState('');
  const [fit, setFit] = useState<{ key: string; points: Pt[] | null }>({ key: 'init', points: null });
  const [draftDialog, setDraftDialog] = useState<{ draft: Draft; status: 'same' | 'stale' | 'new'; ring: Pt[] | null; pen: GeofencePen | null } | null>(null);
  const [draftReady, setDraftReady] = useState(false);
  const [draftFailed, setDraftFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  // the screen is gone (left while a request was on its way): its late answer changes no state, nothing navigates twice
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const [fail, setFail] = useState<Fail | null>(null);
  const [conflict, setConflict] = useState<PenFromServer | null>(null);
  const [nameError, setNameError] = useState(false);
  const [putHint, setPutHint] = useState<string | null>(null);
  const mapRef = useRef<FenceMapHandle>(null);
  const finished = useRef(false);

  const userId = user?.id ?? '';
  const store = useMemo(() => createDraftStore(kv, userId, farmId ?? ''), [userId, farmId]);

  useEffect(() => setPutHint(null), [center]);
  const apply = useCallback((r: EditResult) => {
    if (r.ok) setEd(r.state);
    return r.ok;
  }, []);
  const mutate = (fn: (s: EditorState) => EditResult) => apply(fn(edRef.current));

  // ---- loading ----------------------------------------------------------------------------------------------
  useEffect(() => {
    let alive = true;
    setPhase('loading');
    (async () => {
      try {
        const [pen, all, herd] = await Promise.all([
          initialPenId ? api.getGeofence(initialPenId) : Promise.resolve(null),
          api.getGeofences(),
          api.getAnimals().catch(() => null),
        ]);
        if (!alive) return;
        const ring = pen ? openRingOf(pen.polygon) : null;
        if (pen && !ring) {
          setPhase('failed');
          return;
        }
        setOthers(all.filter((p) => p.id !== initialPenId).map((p) => ({ name: p.name, ring: openRingOf(p.polygon) ?? [] })).filter((o) => o.ring.length >= 3));
        setAnimals(herd);
        setPenName(pen?.name ?? '');
        setServerRing(ring);
        const b: Base = { editToken: pen?.editToken ?? null, ring };
        setBase(b);
        const draft = await store.load(initialPenId);
        if (!alive) return;
        if (draft) {
          setDraftDialog({ draft, status: draftStatus(draft, pen?.editToken), ring, pen });
        } else {
          setEd(createEditor(ring ?? [], !!pen));
          setFit({ key: 'loaded', points: null });
          setDraftReady(true);
        }
        setPhase('ready');
      } catch {
        if (alive) setPhase('failed');
      }
    })();
    return () => {
      alive = false;
    };
  }, [initialPenId, attempt, store]);

  // ---- the draft on the device (written after every step) ---------------------------------------------------
  useEffect(() => {
    if (!draftReady || phase !== 'ready' || finished.current || ed.drag) return;
    const id = setTimeout(async () => {
      if (finished.current) return;
      const untouched = penId !== null && sameShape(base.ring, ed.points) && opId === null;
      if (untouched) {
        await store.clear(penId);
        setDraftFailed(false);
        return;
      }
      const ok = await store.save({ v: 1, penId, name, points: ed.points, base, operationId: opId, savedAt: Date.now() });
      setDraftFailed(!ok);
    }, 150);
    return () => clearTimeout(id);
  }, [ed.points, ed.drag, name, opId, base, penId, draftReady, phase, store]);

  const chooseDraft = (keep: boolean) => {
    const d = draftDialog;
    if (!d) return;
    if (keep) {
      setEd(createEditor(d.draft.points, !!d.draft.penId));
      setName(d.draft.name);
      setOpId(d.draft.operationId);
      setBase(d.draft.base);
    } else {
      void store.clear(penId);
      setEd(createEditor(d.ring ?? [], !!d.pen));
    }
    setFit({ key: keep ? 'draft' : 'loaded', points: null });
    setDraftDialog(null);
    setDraftReady(true);
  };

  // ---- derived ----------------------------------------------------------------------------------------------
  const status = useMemo(() => editorStatus(ed, t, measureTexts(ed.points, center, t)), [ed, t, center]);
  const n = ed.points.length;
  const pointAnimals = useMemo(
    () =>
      (animals ?? [])
        .filter((a) => penId !== null && a.penId === penId && a.lat != null && a.lng != null)
        .map((a) => ({ id: a.id, lng: a.lng as number, lat: a.lat as number, status: KNOWN.includes(a.status) ? a.status : 'offline' })),
    [animals, penId],
  );
  const fitPoints = useMemo(() => {
    if (fit.points) return fit.points;
    const all: Pt[] = [...ed.points, ...(serverRing ?? []), ...pointAnimals.map((a) => [a.lng, a.lat] as Pt)];
    return all;
    // the first fit only: later changes of the points do not move the camera under the user's hand
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fit.key, serverRing, pointAnimals]);
  const fallbackCenter: Pt = [51.157, 43.65];
  const shownServer = serverRing && !sameShape(serverRing, ed.points) ? serverRing : null;
  const canDeleteSel = !(ed.existing && n <= 3);

  // ---- editing ----------------------------------------------------------------------------------------------
  const put = () => {
    if (!center) return;
    const s = edRef.current;
    const useless = uselessPoint(s.points, center);
    if (useless) {
      setPutHint(useless.kind === 'POINT' ? t('fe.s.nearPoint', { i: useless.index + 1 }) : t('fe.s.nearEdge', { a: useless.index + 1, b: ((useless.index + 1) % s.points.length) + 1 }));
      return;
    }
    setPutHint(null);
    let r: EditResult;
    if (s.points.length < 3) r = addPoint(s, center);
    else {
      const ne = nearestEdge(s.points, center);
      r = ne ? insertOnEdge(s, ne.edge, center) : addPoint(s, center);
    }
    if (r.ok) {
      const cleared = select(r.state, null);
      setEd(cleared.ok ? cleared.state : r.state);
    }
  };
  const moveHere = () => {
    const s = edRef.current;
    if (!center || s.selected === null) return;
    const b = beginDrag(s, s.selected);
    if (!b.ok) return;
    const d = dragTo(b.state, center);
    if (!d.ok) return;
    apply(endDrag(d.state));
  };
  const removeSel = () => mutate(deleteSelected);
  const deleteAt = (i: number) => {
    const sel = select(edRef.current, i);
    if (!sel.ok) return;
    const del = deleteSelected(sel.state);
    apply(del.ok ? del : sel);
  };
  const redraw = () => {
    setEd(createEditor([], false));
    setFit({ key: `redraw${Date.now()}`, points: null });
  };

  // ---- navigation inside the editor -------------------------------------------------------------------------
  // while the save request is on its way nothing leaves the editor: the answer would land on a screen that is gone
  const close = () => {
    if (saving) return;
    navigation.goBack();
  };
  const toDraw = () => {
    if (saving) return;
    setStep('draw');
    setFail(null);
  };
  const handleBack = (): boolean => {
    if (draftDialog || saving) return true;
    if (step === 'coords') {
      setStep('list');
      return true;
    }
    if (step === 'list' || step === 'review' || step === 'conflict') {
      toDraw();
      return true;
    }
    if (ed.selected !== null) {
      mutate((s) => select(s, null));
      return true;
    }
    return false;
  };
  useHardwareBack(navigation, handleBack);

  const showOnMap = (i: number) => {
    const p = edRef.current.points[i];
    mutate((s) => select(s, i));
    setFit({ key: `pt${i}-${Date.now()}`, points: p ? [p] : null });
    setStep('draw');
  };
  const openCoords = (mode: 'edit' | 'new' | 'after', index: number) => {
    const p = ed.points[index];
    setLatText(mode === 'edit' && p ? fmtCoord(p[1]) : '');
    setLngText(mode === 'edit' && p ? fmtCoord(p[0]) : '');
    setCoordsFor({ mode, index });
    setStep('coords');
  };
  const latCheck = parseCoord(latText, 'lat');
  const lngCheck = parseCoord(lngText, 'lng');
  const applyCoords = () => {
    if (!coordsFor || !latCheck.ok || !lngCheck.ok) return;
    const at: Pt = [lngCheck.value, latCheck.value];
    const s = edRef.current;
    if (coordsFor.mode === 'edit') {
      const b = beginDrag(s, coordsFor.index);
      if (!b.ok) return;
      const d = dragTo(b.state, at);
      if (!d.ok) return;
      apply(endDrag(d.state));
    } else if (coordsFor.mode === 'after') {
      mutate((st) => insertOnEdge(st, coordsFor.index, at));
    } else {
      mutate((st) => addPoint(st, at));
    }
    setStep('list');
  };

  // ---- review and save --------------------------------------------------------------------------------------
  const outside = useMemo(() => {
    if (!animals || penId === null) return [];
    const mine = animals.filter((a) => a.penId === penId).map((a) => ({ id: a.id, name: a.name, lat: a.lat, lng: a.lng, lastSeenAt: a.lastSeenAt }));
    return animalsOutside(ed.points, base.ring ?? serverRing, mine);
  }, [animals, penId, ed.points, base.ring, serverRing]);
  const overlap = useMemo(() => {
    const idx = overlappingFences(ed.points, others.map((o) => o.ring));
    return idx.length > 0 ? others[idx[0]]?.name ?? null : null;
  }, [ed.points, others]);
  const herdCount = penId ? (animals ?? []).filter((a) => a.penId === penId).length : 0;

  const goReview = () => {
    if (status.blocks) return;
    setFail(null);
    setStep('review');
    setFit({ key: `rv${Date.now()}`, points: null });
  };

  const send = async (token: string | null, id: string, silent: boolean): Promise<void> => {
    setSaving(true);
    setFail(null);
    // the id is written to the draft BEFORE the request: after a lost answer (or a killed app) the repeat carries the same id
    await store.save({ v: 1, penId, name, points: edRef.current.points, base, operationId: id, savedAt: Date.now() });
    try {
      const pts = edRef.current.points;
      const saved = penId ? await api.updateGeofence(penId, patchBody(pts, token, id)) : await api.createGeofence(createBody(name, pts, id));
      finished.current = true;
      await store.clear(penId);
      leaveNotice('fe.saved');
      // an existing pen: back to its screen (it reloads on focus); a new one opens its own screen in the place of the editor
      if (penId) navigation.goBack();
      else {
        navigation.goBack();
        navigation.navigate('Main', { screen: 'Map', params: { screen: 'Pen', params: { penId: saved?.id } } });
      }
    } catch (e) {
      if (!alive.current) return;
      const f = classifySave(e);
      if (f.kind === 'conflict') {
        const plan = conflictPlan(base.ring, f.current);
        if (plan.action === 'retry' && !silent) {
          const nextBase = { ...base, editToken: plan.editToken };
          setBase(nextBase);
          const nid = newOperationId();
          setOpId(nid);
          await send(plan.editToken, nid, true);
          return;
        }
        setConflict(f.current);
        setStep('conflict');
        setSaving(false);
        return;
      }
      if (f.kind === 'opReused') setOpId(newOperationId());
      setFail(f.kind);
      setSaving(false);
    }
  };
  const save = () => {
    if (saving || status.blocks) return;
    if (!penId && name.trim() === '') {
      setNameError(true);
      return;
    }
    const id = opId ?? newOperationId();
    setOpId(id);
    void send(base.editToken, id, false);
  };
  const saveAsNew = () => {
    // the pen is gone: the same drawing becomes a new pen (no old token, no old id)
    void store.clear(penId);
    setPenId(null);
    setBase({ editToken: null, ring: null });
    setServerRing(null);
    setEd((s) => ({ ...s, existing: false }));
    setName(penName);
    setOpId(null);
    setFail(null);
  };

  // conflict choices
  const currentRing = conflict ? openRingOf(conflict.polygon) : null;
  const keepMine = () => {
    const tok = conflict?.editToken;
    if (!tok) {
      setFail('other');
      toDraw();
      return;
    }
    setBase({ editToken: tok, ring: currentRing });
    setServerRing(currentRing);
    const id = newOperationId();
    setOpId(id);
    void send(tok, id, true);
  };
  const keepServer = async () => {
    finished.current = true;
    await store.clear(penId);
    close();
  };
  const backToEdit = () => {
    if (conflict?.editToken) setBase({ editToken: conflict.editToken, ring: currentRing });
    setServerRing(currentRing);
    setConflict(null);
    setFit({ key: `cf${Date.now()}`, points: null });
    toDraw();
  };

  // ---- pieces -----------------------------------------------------------------------------------------------
  const title = penId || initialPenId ? t('fe.title.edit') : t('fe.title.new');
  const sub = penName || undefined;
  const mapProps = {
    points: ed.points,
    selected: ed.selected,
    badPoints: status.badPoints,
    badEdges: status.badEdges,
    serverRing: shownServer,
    animals: pointAnimals,
    pointLabel: (i: number) => t('fe.pt.a11y', { i: i + 1, lat: fmtCoord(ed.points[i][1]), lng: fmtCoord(ed.points[i][0]) }),
    onSelect: (i: number) => mutate((s) => select(s, i)),
    onDragStart: (i: number) => mutate((s) => beginDrag(s, i)),
    onDragMove: (p: Pt) => mutate((s) => dragTo(s, p)),
    onDragEnd: () => mutate(endDrag),
    onDragCancel: () => mutate(cancelDrag),
  };

  const header = (
    <View style={{ minHeight: 64, flexDirection: 'row', alignItems: 'center', paddingLeft: 4, paddingRight: 8, columnGap: 4 }}>
      <IconButton icon={X} label={t('common.close')} onPress={close} color={colors.ink} testID="fe-close" />
      <View style={{ flex: 1, minWidth: 0, paddingVertical: 8 }}>
        <Text accessibilityRole="header" style={typography.title1}>{title}</Text>
        {sub ? <Text numberOfLines={1} style={[typography.bodySm, { color: colors.ink2 }]}>{sub}</Text> : null}
      </View>
    </View>
  );

  const stepBar = (label: string, onBack: () => void, testID: string) => (
    <View style={{ minHeight: 64, flexDirection: 'row', alignItems: 'center', paddingLeft: 4, columnGap: 4 }}>
      <IconButton icon={ArrowLeft} label={t('common.back')} onPress={onBack} color={colors.ink} testID={testID} />
      <Text accessibilityRole="header" style={[typography.title1, { flex: 1 }]}>{label}</Text>
    </View>
  );

  if (phase === 'loading') {
    return (
      <View testID="fe-loading" style={{ flex: 1, backgroundColor: colors.surface0, paddingTop: insets.top }}>
        <View style={{ minHeight: 64, flexDirection: 'row', alignItems: 'center', paddingLeft: 4 }}>
          <IconButton icon={X} label={t('common.close')} onPress={close} color={colors.ink} testID="fe-close" />
        </View>
        <Skeleton rows={3} label={t('fe.loading')} />
      </View>
    );
  }
  if (phase === 'failed') {
    return (
      <View testID="fe-failed" style={{ flex: 1, backgroundColor: colors.surface0, paddingTop: insets.top }}>
        <View style={{ minHeight: 64, flexDirection: 'row', alignItems: 'center', paddingLeft: 4 }}>
          <IconButton icon={X} label={t('common.close')} onPress={close} color={colors.ink} testID="fe-close" />
        </View>
        <Banner kind="danger" text={t('fe.loadFail')} actionLabel={t('common.retry')} onAction={() => setAttempt((a) => a + 1)} />
      </View>
    );
  }

  const draftBody = (d: NonNullable<typeof draftDialog>) => {
    const points = t('fe.draft.pts', { n: d.draft.points.length });
    const when = fmt.ago(new Date(d.draft.savedAt).toISOString());
    if (d.status === 'new') return t('fe.draft.bodyNew', { points, when });
    return t(d.status === 'stale' ? 'fe.draft.stale.body' : 'fe.draft.body', { name: d.pen?.name ?? d.draft.name, points, when });
  };

  // a legend line of the review and conflict maps
  const legend = (dashed: boolean, label: string, key: string) => (
    <View key={key} style={{ flexDirection: 'row', alignItems: 'center', columnGap: 12, minHeight: 32 }}>
      <View importantForAccessibility="no" style={{ width: 32, height: 0, borderTopWidth: dashed ? 3 : 2, borderStyle: dashed ? 'dashed' : 'solid', borderColor: dashed ? colors.ink : colors.mapLine }} />
      <Text style={[typography.bodySm, { color: colors.ink2, flex: 1 }]}>{label}</Text>
    </View>
  );
  const miniMap = (theirs: Pt[] | null, testID: string) => (
    <View testID={testID} style={{ height: wide ? 240 : 200, borderRadius: radius.lg, overflow: 'hidden', backgroundColor: colors.mapLand, marginHorizontal: 16 }} pointerEvents="none">
      <LazyFenceMap
        {...mapProps}
        selected={null}
        badPoints={[]}
        badEdges={[]}
        serverRing={theirs}
        editable={false}
        crosshair={false}
        discs={false}
        fitPad={48}
        fitPoints={[...ed.points, ...(theirs ?? [])]}
        fitKey={`${step}${ed.points.length}${theirs?.length ?? 0}`}
        fallbackCenter={fallbackCenter}
        onCenter={() => {}}
        onClear={() => {}}
        surfaceLabel={t('fe.rv.title')}
      />
    </View>
  );

  const failBanner = () => {
    if (!fail) return null;
    const retry = () => (opId ? void send(base.editToken, opId, false) : save());
    switch (fail) {
      case 'network': return <Banner testID="fe-fail" kind="danger" text={t('fe.err.network')} actionLabel={t('common.retry')} onAction={retry} />;
      case 'noreply': return <Banner testID="fe-fail" kind="warning" text={t('fe.err.noreply')} actionLabel={t('common.retry')} onAction={retry} />;
      case 'invalid': return <Banner testID="fe-fail" kind="danger" text={t('fe.err.invalid')} />;
      case 'forbidden': return <Banner testID="fe-fail" kind="danger" text={t('fe.noRight')} />;
      case 'gone': return <Banner testID="fe-fail" kind="danger" text={t('fe.err.gone')} actionLabel={t('fe.err.gone.act')} onAction={saveAsNew} />;
      case 'opReused': return <Banner testID="fe-fail" kind="danger" text={t('fe.err.reused')} actionLabel={t('common.retry')} onAction={() => void send(base.editToken, newOperationId(), false)} />;
      default: return <Banner testID="fe-fail" kind="danger" text={t('fe.err.other')} actionLabel={t('common.retry')} onAction={retry} />;
    }
  };

  const outsideText = () => {
    if (outside.length === 0) return null;
    if (outside.length === 1) return t('fe.rv.outside.one', { name: outside[0].name, when: outside[0].lastSeenAt ? fmt.ago(outside[0].lastSeenAt) : '' });
    const shown = outside.slice(0, 3).map((a) => a.name).join(', ');
    return t('fe.rv.outside.many', { names: outside.length > 3 ? `${shown} ${t('fe.rv.outside.more', { n: outside.length - 3 })}` : shown });
  };

  // ---- the steps --------------------------------------------------------------------------------------------
  let body: React.ReactNode;

  if (step === 'review') {
    const warn = outsideText();
    body = (
      <>
        {stepBar(t('fe.rv.title'), toDraw, 'fe-rv-back')}
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 16 }} keyboardShouldPersistTaps="handled">
          {miniMap(shownServer, 'fe-rv-map')}
          <View style={{ paddingHorizontal: 16, paddingTop: 8 }}>
            {legend(true, t('fe.rv.legend.new', { n }), 'n')}
            {shownServer ? legend(false, t('fe.rv.legend.old'), 'o') : null}
          </View>
          {!penId ? (
            <View style={{ paddingHorizontal: 16, paddingTop: 12 }}>
              <Field testID="fe-name" label={t('fe.rv.name')} value={name} onChangeText={(v) => { setName(v); setNameError(false); }} maxLength={120} error={nameError ? t('fe.rv.nameReq') : null} autoCapitalize="sentences" />
            </View>
          ) : (
            <LabelValueRow label={t('fe.rv.pen')} value={penName} />
          )}
          {penId ? <LabelValueRow label={t('fe.rv.animals.l')} value={String(herdCount)} divider /> : null}
          {warn ? <Banner testID="fe-outside" kind="warning" text={warn} /> : null}
          {overlap ? <Banner testID="fe-overlap" kind="warning" text={t('fe.rv.overlap', { name: overlap })} /> : null}
          <View style={{ paddingHorizontal: 16, paddingTop: 16 }}>
            <Text style={[typography.bodySm, { color: colors.ink2 }]}>{t(!penId || herdCount === 0 ? 'fe.rv.note.empty' : 'fe.rv.note.herd')}</Text>
          </View>
          {failBanner()}
          {draftFailed ? <Banner kind="warning" text={t('fe.draft.failed')} /> : null}
        </ScrollView>
        <View style={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: Math.max(insets.bottom, 16), borderTopWidth: 1, borderTopColor: colors.borderSubtle }}>
          <Button testID="fe-save" block label={saving ? t('fe.rv.saving') : t('fe.rv.save')} loading={saving} onPress={save} />
        </View>
      </>
    );
  } else if (step === 'conflict') {
    body = (
      <>
        {stepBar(t('fe.cf.title'), toDraw, 'fe-cf-back')}
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 16 }}>
          <Banner testID="fe-conflict" kind="warning" text={t('fe.cf.banner')} />
          <View style={{ height: 12 }} />
          {miniMap(currentRing, 'fe-cf-map')}
          <View style={{ paddingHorizontal: 16, paddingTop: 8 }}>
            {legend(false, t('fe.cf.server'), 's')}
            {legend(true, t('fe.cf.mine'), 'm')}
          </View>
          {failBanner()}
          <View style={{ paddingHorizontal: 16, paddingTop: 24, rowGap: 12 }}>
            <Text style={[typography.bodySm, { color: colors.ink2 }]}>{t('fe.cf.choose')}</Text>
            {/* the primary action destroys nothing; replacing someone else's edit is the danger one, last */}
            <Button testID="fe-cf-back2" block label={t('fe.cf.back')} onPress={backToEdit} />
            <Button testID="fe-cf-server" block variant="tonal" label={t('fe.cf.keepServer')} onPress={() => void keepServer()} />
            <Button testID="fe-cf-mine" block variant="danger" loading={saving} label={t('fe.cf.saveMine')} onPress={keepMine} />
          </View>
        </ScrollView>
      </>
    );
  } else if (step === 'coords' && coordsFor) {
    const lat = latText.trim() === '' ? null : latCheck.ok ? null : coordError(t, latCheck.code, 'lat');
    const lng = lngText.trim() === '' ? null : lngCheck.ok ? null : coordError(t, lngCheck.code, 'lng');
    const edit = coordsFor.mode === 'edit';
    body = (
      <>
        {stepBar(edit ? t('fe.coords.title', { i: coordsFor.index + 1 }) : t('fe.coords.titleNew'), () => setStep('list'), 'fe-co-back')}
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, rowGap: 16 }} keyboardShouldPersistTaps="handled">
          <Field testID="fe-lat" label={t('fe.coords.lat')} help={t('fe.coords.hint')} value={latText} onChangeText={setLatText} keyboardType="numbers-and-punctuation" error={lat} />
          <Field testID="fe-lng" label={t('fe.coords.lng')} help={t('fe.coords.hint')} value={lngText} onChangeText={setLngText} keyboardType="numbers-and-punctuation" error={lng} />
          <Button testID="fe-co-apply" block label={edit ? t('fe.coords.apply') : t('fe.coords.add')} disabled={!(latCheck.ok && lngCheck.ok)} onPress={applyCoords} />
        </ScrollView>
      </>
    );
  } else if (step === 'list') {
    body = (
      <>
        {stepBar(t('fe.list.title', { n }), toDraw, 'fe-list-back')}
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 32 }}>
          {status.tone === 'error' ? <Banner kind="danger" text={[status.title, status.sub].filter(Boolean).join('. ')} /> : null}
          <PointList points={ed.points} status={status} readOnly={ed.readOnly} canDelete={canDeleteSel} beside={false} selected={ed.selected} onEdit={(i) => openCoords('edit', i)} onInsertAfter={(i) => openCoords('after', i)} onShow={showOnMap} onDelete={deleteAt} onAdd={() => openCoords('new', n)} />
        </ScrollView>
      </>
    );
  } else {
    const sel = ed.selected;
    const selPoint = sel !== null ? ed.points[sel] : null;
    const panel = (
      <View style={{ backgroundColor: colors.surface0, borderTopWidth: wide ? 0 : 1, borderTopColor: colors.borderSubtle, paddingHorizontal: 16, paddingTop: 12, paddingBottom: Math.max(insets.bottom, 12), rowGap: 12 }}>
        <View style={{ minHeight: 64, flexDirection: 'row', alignItems: 'center', columnGap: 8 }} accessibilityLiveRegion="polite">
          <View style={{ flex: 1, minWidth: 0 }}>
            {selPoint ? (
              <>
                <Text testID="fe-status-title" style={[typography.title2, { fontSize: 18 }]}>{t('fe.s.sel.t', { i: (sel as number) + 1, n })}</Text>
                <Text testID="fe-status-sub" style={[typography.body, typography.tabular, { color: colors.ink2 }]}>{!canDeleteSel ? t('fe.s.minExisting') : coordsText(selPoint)}</Text>
              </>
            ) : (
              <>
                <Text testID="fe-status-title" style={[typography.title2, { fontSize: 18, color: status.tone === 'error' || putHint ? colors.danger : colors.ink }]}>{status.title}</Text>
                {putHint ? <Text testID="fe-put-hint" style={[typography.bodySm, { color: colors.danger }]}>{putHint}</Text> : status.sub ? <Text testID="fe-status-sub" style={[typography.bodySm, { color: colors.ink2 }]}>{status.sub}</Text> : null}
              </>
            )}
          </View>
          {selPoint ? (
            <IconButton testID="fe-unselect" icon={X} label={t('common.close')} onPress={() => mutate((s) => select(s, null))} color={colors.ink} />
          ) : n > 0 && !wide ? (
            <Button testID="fe-open-list" size="sm" variant="text" label={t('fe.list')} onPress={() => setStep('list')} />
          ) : null}
        </View>
        {draftFailed ? <Text style={[typography.bodySm, { color: colors.danger }]}>{t('fe.draft.failed')}</Text> : null}
        <View style={{ flexDirection: 'row', columnGap: 12, alignItems: 'center' }}>
          {ed.readOnly ? (
            <Button testID="fe-redraw" block variant="tonal" label={t('fe.s.redraw')} onPress={redraw} style={{ flex: 1 }} />
          ) : selPoint ? (
            <>
              <Button testID="fe-move-here" variant="tonal" icon={Crosshair} label={t('fe.moveHere')} onPress={moveHere} style={{ flex: 1 }} />
              <Touch
                testID="fe-delete-point"
                radius={28}
                disabled={!canDeleteSel}
                onPress={removeSel}
                accessibilityRole="button"
                accessibilityLabel={t('fe.delPoint', { n: (sel as number) + 1 })}
                accessibilityState={{ disabled: !canDeleteSel }}
                style={{ width: 56, height: 56, borderRadius: 28, borderWidth: 1, borderColor: canDeleteSel ? colors.line : colors.borderSubtle, alignItems: 'center', justifyContent: 'center' }}
              >
                <Trash size={24} color={canDeleteSel ? colors.danger : colors.disabledText} weight="regular" />
              </Touch>
            </>
          ) : (
            <Button testID="fe-put" icon={Plus} label={t('fe.put')} disabled={n >= COLLAR_MAX_VERTICES} onPress={put} style={{ flex: 1 }} />
          )}
        </View>
        {/* the way forward is where the thumb is: under "put a point", not in the corner of the title bar */}
        {!selPoint ? <Button testID="fe-next" block variant="tonal" label={t('fe.next')} disabled={status.blocks || n === 0} onPress={goReview} /> : null}
      </View>
    );
    const map = (
      <View style={{ flex: 1, overflow: 'hidden' }}>
        <LazyFenceMap
          ref={mapRef}
          {...mapProps}
          editable={!ed.readOnly}
          crosshair={!ed.readOnly}
          fitPoints={fitPoints}
          fitKey={fit.key}
          fallbackCenter={fallbackCenter}
          onCenter={setCenter}
          onClear={() => mutate((s) => select(s, null))}
          surfaceLabel={t('fe.cross.a11y')}
        />
        <View pointerEvents="box-none" style={{ position: 'absolute', right: 12, bottom: 16 }}>
          <ZoomColumn onZoom={(d) => mapRef.current?.zoomBy(d)} onFit={() => { setFit({ key: `fit${Date.now()}`, points: null }); mapRef.current?.fit(); }} labels={{ zoomIn: t('map.ctl.zoomIn'), zoomOut: t('map.ctl.zoomOut'), fit: t('fe.fitAll') }} />
        </View>
        <View pointerEvents="box-none" style={{ position: 'absolute', left: 12, bottom: 36 }}>
          <UndoPlate canUndo={canUndo(ed)} canRedo={canRedo(ed)} onUndo={() => mutate(undo)} onRedo={() => mutate(redo)} labels={{ undo: t('fe.undo'), redo: t('fe.redo') }} />
        </View>
      </View>
    );
    body = wide ? (
      <View style={{ flex: 1, flexDirection: 'row' }}>
        <View style={{ width: 400, borderRightWidth: 1, borderRightColor: colors.borderSubtle }}>
          {header}
          <ScrollView style={{ flex: 1 }}>
            <Divider />
            <PointList points={ed.points} status={status} readOnly={ed.readOnly} canDelete={canDeleteSel} beside selected={ed.selected} onEdit={(i) => openCoords('edit', i)} onInsertAfter={(i) => openCoords('after', i)} onShow={(i) => mutate((s) => select(s, i))} onDelete={deleteAt} onAdd={() => openCoords('new', n)} />
          </ScrollView>
          {panel}
        </View>
        {map}
      </View>
    ) : (
      <>
        {header}
        {map}
        {panel}
      </>
    );
  }

  // on a wide screen the steps that are not the map (review, conflict, coordinates, list) sit in ONE centred 560 dp column, not stretched over 1280
  const column = wide && step !== 'draw';
  return (
    <View testID="fe-screen" style={{ flex: 1, backgroundColor: colors.surface0, paddingTop: insets.top }}>
      {column ? <View style={{ flex: 1, width: '100%', maxWidth: 560, alignSelf: 'center' }}>{body}</View> : body}
      {draftDialog ? <DraftDialog d={draftDialog} body={draftBody(draftDialog)} onChoose={chooseDraft} /> : null}
    </View>
  );
};

// the two dialogs of a draft found on the device (next.md 1.6)
import { Dialog } from '../../ui';
const DraftDialog: React.FC<{ d: { status: 'same' | 'stale' | 'new' }; body: string; onChoose: (keep: boolean) => void }> = ({ d, body, onChoose }) => {
  const { t } = useI18n();
  const { typography, colors } = useTheme();
  const stale = d.status === 'stale';
  return (
    <Dialog
      visible
      testID="fe-draft-dialog"
      title={stale ? t('fe.draft.stale.t') : t('fe.draft.t')}
      onClose={() => onChoose(true)}
      actions={
        <>
          <Button testID="fe-draft-drop" size="sm" variant="danger" label={stale ? t('fe.draft.server') : t('fe.draft.drop')} onPress={() => onChoose(false)} />
          <Button testID="fe-draft-keep" size="sm" variant="filled" label={stale ? t('fe.draft.keepStale') : t('fe.draft.keep')} onPress={() => onChoose(true)} />
        </>
      }
    >
      <Text style={[typography.body, { color: colors.ink2 }]}>{body}</Text>
    </Dialog>
  );
};
