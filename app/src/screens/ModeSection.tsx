import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FormInput } from '../keyboard';
import { View, Text, StyleSheet, TouchableOpacity, Alert } from 'react-native';
import { useTheme, Theme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { tx } from '../i18n/translate';
import type { MsgKey, Tx } from '../i18n/types';
import { api } from '../services/api';
import { errorTx } from '../services/errors';
import { responseDetails } from '../services/simText';
import { useSession } from '../state/session';
import { useLoad } from '../state/useLoad';
import { Animal, CollarResponseDto, DataMode, GeofencePen, SimEvent, SimulationDto } from '../types';

const MODES = [
  { v: 'REAL', label: 'mode.REAL' },
  { v: 'MANUAL', label: 'mode.MANUAL' },
  { v: 'AUTO', label: 'mode.AUTO' },
] as const satisfies readonly { v: DataMode; label: MsgKey }[];
const SPEEDS = [1, 2, 5, 10] as const;
const EVENTS = [
  { v: 'BREACH', label: 'mode.event.BREACH' },
  { v: 'ESCAPE', label: 'mode.event.ESCAPE' },
  { v: 'RETURN', label: 'mode.event.RETURN' },
  { v: 'GPS_LOST', label: 'mode.event.GPS_LOST' },
  { v: 'COLLAR_OFFLINE', label: 'mode.event.COLLAR_OFFLINE' },
  { v: 'COLLAR_ONLINE', label: 'mode.event.COLLAR_ONLINE' },
] as const satisfies readonly { v: SimEvent; label: MsgKey }[];

// local flat-earth geometry (metres): a point `insideM` metres inside the nearest border of the pen
function nearestBorderInside(pen: GeofencePen, lat: number, lng: number, insideM: number) {
  const ring = pen.polygon.coordinates[0];
  const kx = Math.cos((lat * Math.PI) / 180) * 111320;
  const ky = 110574;
  const P = { x: lng * kx, y: lat * ky };
  let best: { x: number; y: number; d: number } | null = null;
  for (let i = 0; i < ring.length - 1; i++) {
    const A = { x: ring[i][0] * kx, y: ring[i][1] * ky };
    const B = { x: ring[i + 1][0] * kx, y: ring[i + 1][1] * ky };
    const dx = B.x - A.x;
    const dy = B.y - A.y;
    const len2 = dx * dx + dy * dy || 1;
    const u = Math.max(0, Math.min(1, ((P.x - A.x) * dx + (P.y - A.y) * dy) / len2));
    const Q = { x: A.x + u * dx, y: A.y + u * dy };
    const d = Math.hypot(P.x - Q.x, P.y - Q.y);
    if (!best || d < best.d) best = { ...Q, d };
  }
  if (!best) return null;
  const d = best.d || 1;
  const ux = (P.x - best.x) / d; // from the border toward the animal (inside)
  const uy = (P.y - best.y) / d;
  return { lat: (best.y + uy * insideM) / ky, lng: (best.x + ux * insideM) / kx };
}

export const ModeSection: React.FC = () => {
  const t = useTheme();
  const { t: tr, tx: txt, fmt } = useI18n();
  const { colors, spacing, typography, hit } = t;
  const styles = useMemo(() => createStyles(t), [t]);
  const { farmId, isOwner, dataMode, modeState, beginModeWrite, refreshMode } = useSession();
  const [sim, setSim] = useState<SimulationDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tx: Tx; error?: boolean } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [latS, setLatS] = useState('');
  const [lngS, setLngS] = useState('');
  const [speed, setSpeed] = useState<1 | 2 | 5 | 10>(1);
  const [last, setLast] = useState<CollarResponseDto | null>(null);

  const animals = useLoad(() => api.getAnimals());
  const pens = useLoad(() => api.getGeofences());
  const reloadAnimals = animals.reload;
  const demoAnimals = (animals.data ?? []).filter((a) => a.isDemo);
  const current: Animal | undefined = demoAnimals.find((a) => a.id === selected);

  const poll = useCallback(async () => {
    // a late answer (other farm, A -> B -> A, signed-out user, older than a mode change) is dropped by the ticket
    const w = beginModeWrite('read');
    try {
      const s = await api.getSimulation(farmId!);
      if (!w.commit(s.dataMode)) return;
      setSim(s);
      setSpeed(s.speed);
    } catch (e) {
      if (w.fail()) setMsg({ tx: errorTx(e), error: true });
    }
  }, [farmId, beginModeWrite]);

  // initial read; while AUTO is on, poll every ~10 s (this component exists only while Settings is open)
  useEffect(() => {
    poll();
  }, [poll]);
  useEffect(() => {
    if (dataMode !== 'AUTO') return;
    const id = setInterval(() => {
      poll();
      reloadAnimals();
    }, 10000);
    return () => clearInterval(id);
  }, [dataMode, poll, reloadAnimals]);

  const run = async (fn: () => Promise<Tx | void>) => {
    setBusy(true);
    setMsg(null);
    try {
      const done = await fn();
      if (done) setMsg({ tx: done });
    } catch (e) {
      setMsg({ tx: errorTx(e), error: true });
    } finally {
      setBusy(false);
    }
  };

  // every simulation / mode change: the answer is applied only if it is still the newest and the same session and farm
  const mutateSim = async (call: () => Promise<SimulationDto>) => {
    const w = beginModeWrite('mutation');
    let s: SimulationDto;
    try {
      s = await call();
    } catch (e) {
      w.fail();
      throw e;
    }
    if (!w.commit(s.dataMode)) return;
    setSim(s);
    setSpeed(s.speed);
    animals.reload();
    pens.reload();
  };

  const changeMode = (m: DataMode) => {
    if (m === dataMode) return;
    const go = () =>
      run(async () => {
        await mutateSim(() => (m === 'AUTO' ? api.startSimulation(farmId!, { speed }) : api.setDataMode(farmId!, m)));
      });
    if (m === 'REAL') {
      Alert.alert(
        tr('mode.confirm.title'),
        tr('mode.confirm.body'),
        [
          { text: tr('common.cancel'), style: 'cancel' },
          { text: tr('mode.confirm.ok'), style: 'destructive', onPress: go },
        ],
      );
    } else go();
  };

  const sendTelemetry = (lat: number, lng: number) =>
    run(async () => {
      setLast(await api.simTelemetry(farmId!, { animalId: selected!, lat, lng }));
      animals.reload();
      return tx('mode.posSent');
    });

  const manualPos = () => {
    const lat = parseFloat(latS.replace(',', '.'));
    const lng = parseFloat(lngS.replace(',', '.'));
    if (!isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      setMsg({ tx: tx('mode.err.coords'), error: true });
      return;
    }
    sendTelemetry(lat, lng);
  };

  const toBorder = () => {
    const list = pens.data ?? [];
    const pen = list.find((p) => p.id === current?.penId) ?? list.find((p) => p.isDemo) ?? list[0];
    if (!pen || !current || current.lat == null || current.lng == null) {
      setMsg({ tx: tx('mode.err.noPos'), error: true });
      return;
    }
    const p = nearestBorderInside(pen, current.lat, current.lng, 3);
    if (!p) {
      setMsg({ tx: tx('mode.err.noBorder'), error: true });
      return;
    }
    sendTelemetry(p.lat, p.lng);
  };

  const fireEvent = (ev: SimEvent) =>
    run(async () => {
      const r = await api.simEvent(farmId!, selected!, ev);
      setLast('zone' in r ? r : null);
      animals.reload();
      return tx('mode.eventDone');
    });

  const addAnimal = () =>
    run(async () => {
      const a = await api.simAddAnimal(farmId!);
      setSelected(a.id);
      animals.reload();
      pens.reload();
      return tx('mode.added', { name: a.name });
    });

  const chip = (key: string, active: boolean, label: string, onPress: () => void, disabled?: boolean) => (
    <TouchableOpacity
      key={key}
      style={[styles.chip, active && styles.chipActive, disabled && { opacity: 0.5 }]}
     
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
    >
      <Text style={[styles.chipText, active && styles.chipTextActive]}>{label}</Text>
    </TouchableOpacity>
  );

  const btn = (label: string, onPress: () => void, secondary?: boolean) => (
    <TouchableOpacity
      style={[styles.btn, secondary && styles.btnSecondary]}
     
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
    >
      <Text style={[styles.btnText, secondary && { color: colors.ink }]}>{label}</Text>
    </TouchableOpacity>
  );

  const modeKey = MODES.find((m) => m.v === dataMode)?.label;
  const lastExtra = last?.distanceToBorderMeters != null ? [tr('mode.distance', { m: fmt.num(Math.round(last.distanceToBorderMeters)) })] : [];

  return (
    <View style={styles.card}>
      <Text style={[typography.caption, { color: colors.ink2 }]}>{tr('mode.title')}</Text>

      {dataMode === null ? (
        // not confirmed: no mode chips and no demo controls, never a guess
        <View style={{ gap: spacing.sm }}>
          <Text style={typography.body}>{tr(modeState.kind === 'error' ? 'notice.mode.failed' : 'notice.mode.checking')}</Text>
          {modeState.kind === 'error' && btn(tr('common.retry'), refreshMode, true)}
        </View>
      ) : !isOwner ? (
        <Text style={typography.body}>{tr('mode.current', { mode: modeKey ? tr(modeKey) : '' })}</Text>
      ) : (
        <>
          {sim && !sim.enabled && (
            <Text style={[typography.caption, { color: colors.signal }]}>{tr('mode.simDisabled')}</Text>
          )}
          <View style={styles.chips}>
            {MODES.map((m) =>
              chip(m.v, dataMode === m.v, tr(m.label), () => changeMode(m.v), busy || (!!sim && !sim.enabled && m.v !== 'REAL')),
            )}
          </View>

          {dataMode === 'REAL' && (
            <Text style={typography.caption}>{tr('mode.realHint')}</Text>
          )}

          {dataMode === 'AUTO' && (
            <View style={{ gap: spacing.sm }}>
              <Text style={typography.body}>
                {tr('mode.simStats', {
                  state: sim?.running ? tr('mode.running') : tr('mode.stopped'),
                  animals: sim?.demo.animals ?? '…',
                  alerts: sim?.demo.alerts ?? '…',
                })}
              </Text>
              {sim?.until && (
                <Text style={typography.caption}>{tr('mode.until', { time: fmt.time(sim.until) })}</Text>
              )}
              <Text style={styles.label}>{tr('mode.speed')}</Text>
              <View style={styles.chips}>
                {SPEEDS.map((s) =>
                  chip(
                    String(s),
                    speed === s,
                    `x${s}`,
                    () =>
                      run(async () => {
                        setSpeed(s);
                        if (sim?.running) await mutateSim(() => api.setSimulationSpeed(farmId!, s));
                      }),
                    busy,
                  ),
                )}
              </View>
              <View style={styles.chips}>
                {sim?.running
                  ? btn(tr('mode.stop'), () => run(() => mutateSim(() => api.stopSimulation(farmId!))), true)
                  : btn(tr('mode.start'), () => run(() => mutateSim(() => api.startSimulation(farmId!, { speed }))))}
                {btn(tr('mode.reset'), () => run(() => mutateSim(() => api.resetSimulation(farmId!))), true)}
              </View>
            </View>
          )}

          {dataMode === 'MANUAL' && (
            <View style={{ gap: spacing.sm }}>
              <Text style={styles.label}>{tr('mode.demoAnimal')}</Text>
              <View style={styles.chips}>
                {demoAnimals.map((a) => chip(a.id, selected === a.id, a.name, () => setSelected(a.id)))}
                {btn(tr('mode.addDemo'), addAnimal, true)}
              </View>

              {current && (
                <>
                  <Text style={typography.caption}>
                    {tr('mode.position', {
                      pos: current.lat != null && current.lng != null ? fmt.coord(current.lat, current.lng) : tr('mode.posUnset'),
                    })}
                  </Text>
                  <View style={{ flexDirection: 'row', gap: spacing.sm }}>
                    <FormInput
                      style={[styles.input, { flex: 1 }]}
                      returnKeyType="next"
                      blurOnSubmit={false}
                      value={latS}
                      onChangeText={setLatS}
                      placeholder={tr('mode.lat')}
                      placeholderTextColor={colors.ink3}
                      keyboardType="numbers-and-punctuation"
                      accessibilityLabel={tr('mode.lat')}
                    />
                    <FormInput
                      style={[styles.input, { flex: 1 }]}
                      returnKeyType="done"
                      value={lngS}
                      onChangeText={setLngS}
                      placeholder={tr('mode.lng')}
                      placeholderTextColor={colors.ink3}
                      keyboardType="numbers-and-punctuation"
                      accessibilityLabel={tr('mode.lng')}
                    />
                  </View>
                  <View style={styles.chips}>
                    {btn(tr('mode.sendPos'), manualPos)}
                    {btn(tr('mode.toBorder'), toBorder, true)}
                    {btn(tr('mode.beyond'), () => fireEvent('BREACH'), true)}
                  </View>
                  <Text style={styles.label}>{tr('mode.events')}</Text>
                  <View style={styles.chips}>{EVENTS.map((e) => chip(e.v, false, tr(e.label), () => fireEvent(e.v), busy))}</View>
                  {last && (
                    <Text style={typography.caption}>
                      {tr('mode.response', { details: responseDetails(tr, last, lastExtra) })}
                    </Text>
                  )}
                </>
              )}
            </View>
          )}
        </>
      )}

      {msg && <Text style={[typography.caption, { color: msg.error ? colors.signal : colors.ok }]}>{txt(msg.tx)}</Text>}
    </View>
  );
};

const createStyles = ({ colors, spacing, radius, typography, sizes }: Theme) =>
  StyleSheet.create({
    card: {
      backgroundColor: colors.surface1,
      borderRadius: radius.md,
      padding: spacing.md,
      borderWidth: 1,
      borderColor: colors.borderSubtle,
      marginBottom: spacing.md,
      gap: spacing.sm,
    },
    label: { ...typography.caption, color: colors.ink2 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, alignItems: 'center' },
    chip: { minHeight: sizes.touch, minWidth: sizes.touch, justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: radius.pill, backgroundColor: colors.surface2 },
    chipActive: { backgroundColor: colors.primary },
    chipText: { ...typography.caption, color: colors.ink },
    chipTextActive: { color: colors.onPrimary, fontWeight: '700' },
    input: {
      backgroundColor: colors.surface2,
      borderRadius: radius.md,
      minHeight: sizes.touch, minWidth: sizes.touch,
      paddingHorizontal: spacing.md,
      color: colors.ink,
      borderWidth: 1,
      borderColor: colors.borderSubtle,
    },
    btn: {
      minHeight: sizes.btnCompact, minWidth: sizes.touch,
      paddingHorizontal: spacing.md,
      backgroundColor: colors.primary,
      borderRadius: radius.sm,
      justifyContent: 'center',
      alignItems: 'center',
    },
    btnSecondary: { backgroundColor: colors.surface2, borderWidth: 1, borderColor: colors.borderSubtle },
    btnText: { ...typography.caption, color: colors.onPrimary, fontWeight: '600' },
  });
