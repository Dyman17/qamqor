import React, { useCallback, useEffect, useState } from 'react';
import { View, Text } from 'react-native';
import { Plus } from 'phosphor-react-native/lib/module/icons/Plus';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { tx } from '../i18n/translate';
import type { MsgKey, Tx } from '../i18n/types';
import { api } from '../services/api';
import { errorTx } from '../services/errors';
import { responseDetails } from '../services/simText';
import { useSession } from '../state/session';
import { useLoad } from '../state/useLoad';
import { Banner, Button, Chip, ChoiceRow, Dialog, Field, SectionTitle } from '../ui';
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

export const ModeSection: React.FC<{ /** a confirmation of what was done goes to the screen's message (snackbar) */ onToast: (m: Tx) => void }> = ({ onToast }) => {
  const { colors, typography } = useTheme();
  const { t: tr, tx: txt, fmt } = useI18n();
  const { farmId, isOwner, dataMode, modeState, beginModeWrite, refreshMode } = useSession();
  const [sim, setSim] = useState<SimulationDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tx: Tx; error?: boolean } | null>(null);
  const [confirmReal, setConfirmReal] = useState(false);
  const [confirmDemo, setConfirmDemo] = useState<DataMode | null>(null);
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
      if (done) onToast(done);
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

  const applyMode = (m: DataMode) =>
    run(async () => {
      await mutateSim(() => (m === 'AUTO' ? api.startSimulation(farmId!, { speed }) : api.setDataMode(farmId!, m)));
    });
  // going back to REAL deletes the demo data: asked first, in a dialog
  const changeMode = (m: DataMode) => {
    if (m === dataMode) return;
    if (m === 'REAL') setConfirmReal(true);
    else if (dataMode === 'REAL') setConfirmDemo(m); // from the real data into a demo: asked first (a demo adds test animals and alerts)
    else applyMode(m);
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

  const modeKey = MODES.find((m) => m.v === dataMode)?.label;
  const lastExtra = last?.distanceToBorderMeters != null ? [tr('mode.distance', { m: fmt.num(Math.round(last.distanceToBorderMeters)) })] : [];
  const group = { paddingHorizontal: 16, rowGap: 16 } as const;
  const chips = { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 16, paddingVertical: 8 } as const;
  const buttons = { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 8 } as const;
  const label = (text: string) => <Text style={[typography.labelL, { color: colors.ink }]}>{text}</Text>;

  return (
    <View>
      <SectionTitle>{tr('mode.title')}</SectionTitle>

      {dataMode === null ? (
        // not confirmed: no mode choice and no demo controls, never a guess
        <View style={group}>
          <Text style={typography.body}>{tr(modeState.kind === 'error' ? 'notice.mode.failed' : 'notice.mode.checking')}</Text>
          {modeState.kind === 'error' ? <Button variant="tonal" size="sm" label={tr('common.retry')} onPress={refreshMode} /> : null}
        </View>
      ) : !isOwner ? (
        <View style={group}>
          <Text style={typography.body}>{tr('mode.current', { mode: modeKey ? tr(modeKey) : '' })}</Text>
        </View>
      ) : (
        <>
          {sim && !sim.enabled ? <Banner kind="neutral" text={tr('mode.simDisabled')} /> : null}
          <View accessibilityRole="radiogroup" accessibilityLabel={tr('mode.title')}>
            {MODES.map((m) => (
              <ChoiceRow
                key={m.v}
                kind="radio"
                checked={dataMode === m.v}
                label={tr(m.label)}
                description={m.v === 'REAL' ? tr('mode.realHint') : undefined}
                disabled={busy || (!!sim && !sim.enabled && m.v !== 'REAL')}
                onPress={() => changeMode(m.v)}
                testID={`mode-${m.v}`}
              />
            ))}
          </View>

          {dataMode === 'AUTO' && (
            <View style={[group, { paddingTop: 8 }]}>
              <Text style={typography.body}>
                {tr('mode.simStats', {
                  state: sim?.running ? tr('mode.running') : tr('mode.stopped'),
                  animals: sim?.demo.animals ?? '…',
                  alerts: sim?.demo.alerts ?? '…',
                })}
              </Text>
              {sim?.until ? <Text style={[typography.bodySm, { color: colors.ink2 }]}>{tr('mode.until', { time: fmt.time(sim.until) })}</Text> : null}
              <View style={{ rowGap: 8 }}>
                {label(tr('mode.speed'))}
                <View style={chips}>
                  {SPEEDS.map((s) => (
                    <Chip
                      key={s}
                      selected={speed === s}
                      label={`x${s}`}
                      onPress={() =>
                        busy ||
                        run(async () => {
                          setSpeed(s);
                          if (sim?.running) await mutateSim(() => api.setSimulationSpeed(farmId!, s));
                        })
                      }
                    />
                  ))}
                </View>
              </View>
              <View style={buttons}>
                {sim?.running ? (
                  <Button variant="tonal" size="sm" label={tr('mode.stop')} disabled={busy} onPress={() => run(() => mutateSim(() => api.stopSimulation(farmId!)))} />
                ) : (
                  <Button size="sm" label={tr('mode.start')} disabled={busy} onPress={() => run(() => mutateSim(() => api.startSimulation(farmId!, { speed })))} />
                )}
                <Button variant="tonal" size="sm" label={tr('mode.reset')} disabled={busy} onPress={() => run(() => mutateSim(() => api.resetSimulation(farmId!)))} />
              </View>
            </View>
          )}

          {dataMode === 'MANUAL' && (
            <View style={[group, { paddingTop: 8 }]}>
              <View style={{ rowGap: 8 }}>
                {label(tr('mode.demoAnimal'))}
                <View style={chips}>
                  {demoAnimals.map((a) => (
                    <Chip key={a.id} selected={selected === a.id} label={a.name} onPress={() => setSelected(a.id)} />
                  ))}
                </View>
                <View style={buttons}>
                  <Button variant="tonal" size="sm" icon={Plus} label={tr('mode.addDemo')} disabled={busy} onPress={addAnimal} />
                </View>
              </View>

              {current && (
                <>
                  <Text style={[typography.bodySm, { color: colors.ink2 }]}>
                    {tr('mode.position', {
                      pos: current.lat != null && current.lng != null ? fmt.coord(current.lat, current.lng) : tr('mode.posUnset'),
                    })}
                  </Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 24 }}>
                    <View style={{ flexGrow: 1, flexBasis: 140 }}>
                      <Field label={tr('mode.lat')} returnKeyType="next" blurOnSubmit={false} value={latS} onChangeText={setLatS} keyboardType="numbers-and-punctuation" />
                    </View>
                    <View style={{ flexGrow: 1, flexBasis: 140 }}>
                      <Field label={tr('mode.lng')} returnKeyType="done" value={lngS} onChangeText={setLngS} keyboardType="numbers-and-punctuation" />
                    </View>
                  </View>
                  <View style={buttons}>
                    <Button size="sm" label={tr('mode.sendPos')} disabled={busy} onPress={manualPos} />
                    <Button variant="tonal" size="sm" label={tr('mode.toBorder')} disabled={busy} onPress={toBorder} />
                    <Button variant="tonal" size="sm" label={tr('mode.beyond')} disabled={busy} onPress={() => fireEvent('BREACH')} />
                  </View>
                  <View style={{ rowGap: 8 }}>
                    {label(tr('mode.events'))}
                    <View style={buttons}>
                      {EVENTS.map((e) => (
                        <Button key={e.v} variant="outlined" size="sm" label={tr(e.label)} disabled={busy} onPress={() => fireEvent(e.v)} />
                      ))}
                    </View>
                  </View>
                  {last ? <Text style={[typography.bodySm, { color: colors.ink2 }]}>{tr('mode.response', { details: responseDetails(tr, last, lastExtra) })}</Text> : null}
                </>
              )}
            </View>
          )}
        </>
      )}

      {msg?.error ? (
        <View style={{ paddingTop: 8 }}>
          <Banner kind="danger" text={txt(msg.tx)} />
        </View>
      ) : null}

      <Dialog
        visible={confirmDemo !== null}
        title={tr('mode.demo.title')}
        onClose={() => setConfirmDemo(null)}
        actions={
          <>
            <Button variant="text" size="sm" label={tr('common.cancel')} onPress={() => setConfirmDemo(null)} />
            <Button
              size="sm"
              testID="mode-confirm-demo"
              label={tr('mode.demo.ok')}
              onPress={() => {
                const m = confirmDemo;
                setConfirmDemo(null);
                if (m) applyMode(m);
              }}
            />
          </>
        }
      >
        <Text style={[typography.bodySm, { color: colors.ink2 }]}>{tr('mode.demo.body')}</Text>
      </Dialog>

      <Dialog
        visible={confirmReal}
        title={tr('mode.confirm.title')}
        onClose={() => setConfirmReal(false)}
        actions={
          <>
            <Button variant="text" size="sm" label={tr('common.cancel')} onPress={() => setConfirmReal(false)} />
            <Button
              variant="dangerFilled"
              size="sm"
              testID="mode-confirm-real"
              label={tr('mode.confirm.ok')}
              onPress={() => {
                setConfirmReal(false);
                applyMode('REAL');
              }}
            />
          </>
        }
      >
        <Text style={[typography.bodySm, { color: colors.ink2 }]}>{tr('mode.confirm.body')}</Text>
      </Dialog>
    </View>
  );
};
