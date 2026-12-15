// "Карта без интернета": the saved areas of the map. Each download stays inside the provider's limits (src/offline/limits.ts):
// at most 3,000 tiles (counted BEFORE the start), at most 50 MB (watched during the download: over it, the pack is stopped and deleted),
// 4 parallel requests and an own User-Agent (native, plugins/withOfflineHttpPolicy.js; without it the button is not offered).
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { useSession } from '../state/session';
import { useTopPad } from '../state/useTopPad';
import { columnStyle } from '../navigation/layout';
import { api } from '../services/api';
import { useLoad } from '../state/useLoad';
import { STYLE_URL } from '../map/baseMap';
import { Banner, Button, Divider, SectionTitle, TopBar } from '../ui';
import { boundsOf, overrun, planPack, MAX_BYTES, type Bounds } from '../offline/limits';
import { isOurs, packUi, type PackMeta, type PackStatusLike, type PackUi } from '../offline/packState';
import { createPack, deletePack, listPacks, offlineSupported, pausePack, type SavedPack } from '../offline/native';
import { downloadAllowed } from '../offline/policy';

interface Row { id: string; name: string; createdAt: string | null; bytes: number; ui: PackUi }

const toRow = (p: SavedPack, flags: { errored?: boolean; paused?: boolean } = {}): Row | null => {
  if (!isOurs(p.meta)) return null;
  return { id: p.id, name: p.meta.name, createdAt: p.meta.createdAt, bytes: p.status?.completedResourceSize ?? 0, ui: packUi(p.status, flags) };
};
const mb = (bytes: number) => (bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 1 : 0);

export const OfflineMapsScreen: React.FC<{ navigation: any }> = ({ navigation }) => {
  const { colors, typography } = useTheme();
  const { t, fmt } = useI18n();
  const { farm } = useSession();
  const topPad = useTopPad(0);
  const pens = useLoad(() => api.getGeofences(), navigation);
  const animals = useLoad(() => api.getAnimals(), navigation);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [live, setLive] = useState<{ id: string; status: PackStatusLike; paused: boolean; errored: boolean } | null>(null);
  const [notice, setNotice] = useState<'tooLarge' | 'failed' | null>(null);
  const [starting, setStarting] = useState(false);
  const [allowed, setAllowed] = useState(false);
  useEffect(() => { void downloadAllowed().then(setAllowed); }, []);
  const stopped = useRef<Set<string>>(new Set());

  const refresh = useCallback(async () => {
    const packs = await listPacks();
    setRows(packs ? packs.map((p) => toRow(p)).filter((r): r is Row => !!r) : []);
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const area = useMemo<Bounds | null>(() => {
    const pts: Array<[number, number]> = [];
    for (const p of pens.data ?? []) for (const ring of p.polygon.coordinates) for (const c of ring) pts.push([c[0], c[1]]);
    for (const a of animals.data ?? []) if (a.lat != null && a.lng != null) pts.push([a.lng, a.lat]);
    return boundsOf(pts);
  }, [pens.data, animals.data]);
  const plan = useMemo(() => (area ? planPack(area) : null), [area]);
  const loaded = !pens.loading && !animals.loading;

  const remove = async (id: string) => {
    stopped.current.add(id);
    try { await deletePack(id); } catch { /* listed again below, still deletable */ }
    setLive((l) => (l?.id === id ? null : l));
    await refresh();
  };

  const onProgress = (id: string, status: PackStatusLike) => {
    if (stopped.current.has(id)) return;
    if (overrun(status)) { // past a limit of the provider: stop, delete, say so
      setNotice('tooLarge');
      void remove(id);
      return;
    }
    setLive((l) => ({ id, status, paused: false, errored: l?.errored ?? false }));
    if (status.state === 'complete') void refresh();
  };
  const onError = (id: string, _message: string) => {
    if (stopped.current.has(id)) return;
    setNotice('failed');
    setLive((l) => (l && l.id === id ? { ...l, errored: true } : l));
  };

  const start = async () => {
    if (!plan || !plan.ok || starting || live) return;
    setStarting(true);
    setNotice(null);
    try {
      const meta: PackMeta = { app: 'qamqor', name: farm?.farmName ?? t('offline.areaDefault'), createdAt: new Date().toISOString() };
      const id = await createPack({ styleUrl: STYLE_URL, bounds: plan.bounds, minZoom: plan.minZoom, maxZoom: plan.maxZoom, meta }, onProgress, onError);
      stopped.current.delete(id);
      setLive((l) => l ?? { id, status: { state: 'active', percentage: 0, completedResourceCount: 0, requiredResourceCount: 0, completedResourceSize: 0, completedTileCount: 0 }, paused: false, errored: false });
    } catch {
      setNotice('failed');
    } finally {
      setStarting(false);
      void refresh();
    }
  };
  const pause = async () => {
    if (!live) return;
    try { await pausePack(live.id); } catch { /* the pack stays; Delete is offered next */ }
    setLive({ ...live, paused: true });
  };

  const shown: Row[] = (rows ?? []).map((r) => (live && live.id === r.id ? toRow({ id: r.id, meta: { app: 'qamqor', name: r.name, createdAt: r.createdAt ?? '' }, bounds: [0, 0, 0, 0], status: live.status }, { errored: live.errored, paused: live.paused }) ?? r : r));
  const busy = !!live && !shown.some((r) => r.id === live.id && r.ui === 'ready');
  const word = (ui: PackUi) => t(`offline.state.${ui}` as const);

  return (
    <View testID="offline-screen" style={{ flex: 1, backgroundColor: colors.surface0, paddingTop: topPad }}>
      <View style={columnStyle('form')}>
        <TopBar title={t('offline.title')} onBack={() => navigation.goBack()} backTestID="offline-back" />
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={[{ paddingBottom: 32 }, columnStyle('form')]}>
        <View style={{ paddingHorizontal: 16, rowGap: 16 }}>
          <Text style={typography.body}>{t('offline.lead')}</Text>
          {!offlineSupported() ? <Banner kind="neutral" text={t('offline.unavailable')} /> : null}
          {notice === 'tooLarge' ? <Banner kind="danger" text={t('offline.err.tooLarge', { mb: MAX_BYTES / 1_000_000 })} /> : null}
          {notice === 'failed' ? <Banner kind="danger" text={t('offline.err.failed')} /> : null}
        </View>

        {offlineSupported() ? (
          <>
            <SectionTitle first>{t('offline.saved')}</SectionTitle>
            {rows === null ? <Text style={[typography.body, { paddingHorizontal: 16 }]}>{t('offline.loading')}</Text> : null}
            {rows !== null && shown.length === 0 ? <Text testID="offline-empty" style={[typography.body, { paddingHorizontal: 16, color: colors.ink2 }]}>{t('offline.none')}</Text> : null}
            {shown.map((r, i) => (
              <View key={r.id} testID="offline-row">
                {i > 0 ? <Divider /> : null}
                <View style={{ paddingHorizontal: 16, paddingVertical: 12, rowGap: 8 }}>
                  <Text style={typography.bodyL}>{r.name}</Text>
                  <Text testID="offline-row-meta" style={[typography.bodySm, { color: colors.ink2 }]}>
                    {[word(r.ui), r.bytes > 0 ? t('offline.mb', { n: mb(r.bytes) }) : null, r.createdAt ? fmt.stamp(r.createdAt) : null].filter(Boolean).join(' · ')}
                  </Text>
                  {live && live.id === r.id && r.ui === 'downloading' ? (
                    <>
                      <Text testID="offline-progress" accessibilityLiveRegion="polite" style={typography.bodySm}>{t('offline.progress', { pct: Math.round(live.status.percentage), tiles: live.status.completedTileCount })}</Text>
                      <Button testID="offline-pause" variant="tonal" label={t('offline.pause')} onPress={() => void pause()} />
                    </>
                  ) : (
                    <Button testID="offline-delete" variant="danger" label={t('offline.delete')} onPress={() => void remove(r.id)} />
                  )}
                </View>
              </View>
            ))}

            <SectionTitle>{t('offline.save')}</SectionTitle>
            <View style={{ paddingHorizontal: 16, rowGap: 12 }}>
              {!loaded ? <Text style={typography.body}>{t('offline.loading')}</Text> : null}
              {loaded && !plan ? <Text testID="offline-noarea" style={typography.body}>{t('offline.noArea')}</Text> : null}
              {plan && plan.ok ? (
                <>
                  <Text testID="offline-estimate" style={typography.bodyL}>{t('offline.fits')}</Text>
                  <Text testID="offline-detail" style={[typography.bodySm, { color: colors.ink2 }]}>{t('offline.detail', { tiles: t('offline.tiles', { n: plan.tiles }), from: plan.minZoom, to: plan.maxZoom })}</Text>
                </>
              ) : null}
              {plan && !plan.ok ? (
                <Text testID="offline-toobig" style={typography.bodyL}>{plan.reason === 'tooBig' ? t('offline.tooBig') : t('offline.noArea')}</Text>
              ) : null}
              {plan && plan.ok ? <Text style={[typography.bodySm, { color: colors.ink2 }]}>{t('offline.sizeNote', { mb: MAX_BYTES / 1_000_000 })}</Text> : null}
              {allowed ? (
                <Button testID="offline-start" block label={t('offline.start')} loading={starting} disabled={!plan || !plan.ok || busy} onPress={() => void start()} />
              ) : (
                <Text testID="offline-disabled" style={[typography.bodySm, { color: colors.ink2 }]}>{t('offline.noPolicy')}</Text>
              )}
              <Text style={[typography.bodySm, { color: colors.ink2 }]}>{t('offline.attribution')}</Text>
            </View>
          </>
        ) : null}
      </ScrollView>
    </View>
  );
};
