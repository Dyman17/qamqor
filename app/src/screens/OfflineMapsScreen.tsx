// "Карта без интернета": the saved areas of the map. Each download stays inside the provider's limits (src/offline/limits.ts):
// at most 3,000 tiles (counted BEFORE the start), at most 50 MB (watched during the download: over it, the pack is stopped and deleted),
// 4 parallel requests and an own User-Agent (native, plugins/withOfflineHttpPolicy.js; without it the button is not offered).
// A ready area is UPDATED, not duplicated: the new pack replaces the old one only after it is ready (src/offline/refresh.ts).
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { MapTrifold } from 'phosphor-react-native/lib/module/icons/MapTrifold';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { useSession } from '../state/session';
import { useTopPad } from '../state/useTopPad';
import { columnStyle } from '../navigation/layout';
import { api } from '../services/api';
import { useLoad } from '../state/useLoad';
import { STYLE_URL } from '../map/baseMap';
import { Banner, Button, Dialog, Divider, TopBar } from '../ui';
import { areaPoints, boundsOf, overrun, planPack, MAX_BYTES, type Bounds } from '../offline/limits';
import { isOurs, packUi, type PackMeta, type PackStatusLike, type PackUi } from '../offline/packState';
import { decideStart } from '../offline/refresh';
import { createPack, deletePack, listPacks, offlineSupported, pausePack, type SavedPack } from '../offline/native';
import { downloadAllowed } from '../offline/policy';
import { formatNumber } from '../i18n/format';

interface Row { id: string; name: string; createdAt: string | null; bytes: number; ui: PackUi; bounds: Bounds }

const toRow = (p: SavedPack, flags: { errored?: boolean; paused?: boolean } = {}): Row | null => {
  if (!isOurs(p.meta)) return null;
  return { id: p.id, name: p.meta.name, createdAt: p.meta.createdAt, bytes: p.status?.completedResourceSize ?? 0, ui: packUi(p.status, flags), bounds: p.bounds };
};
// the action sits in the row's line: less padding so the name keeps its room. A name that only just fits was measured one line too tall on
// the phone (emulator run 49614172182: the title box was two lines high, the secondary line far below it)
const ROW_BUTTON = { paddingLeft: 8, paddingRight: 8, alignSelf: 'center' as const };
const mb = (bytes: number) => formatNumber(bytes / 1_000_000, bytes < 10_000_000 ? { minFrac: 1, maxFrac: 1 } : { maxFrac: 0 }); // the decimal comma of the app

export const OfflineMapsScreen: React.FC<{ navigation: any }> = ({ navigation }) => {
  const { colors, typography } = useTheme();
  const { t, fmt } = useI18n();
  const { farm } = useSession();
  const topPad = useTopPad();
  const pens = useLoad(() => api.getGeofences(), navigation);
  const animals = useLoad(() => api.getAnimals(), navigation);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [live, setLive] = useState<{ id: string; status: PackStatusLike; paused: boolean; errored: boolean } | null>(null);
  const [notice, setNotice] = useState<'tooLarge' | 'failed' | null>(null);
  const [starting, setStarting] = useState(false);
  const [listFailed, setListFailed] = useState(false);
  const [allowed, setAllowed] = useState(false);
  useEffect(() => { void downloadAllowed().then(setAllowed); }, []);
  const stopped = useRef<Set<string>>(new Set());
  /** new pack id -> the old packs it replaces once it is ready */
  const replaces = useRef<Map<string, string[]>>(new Map());

  const refresh = useCallback(async () => {
    const packs = await listPacks();
    // a failed read of the saved areas is not an empty list: it says so and offers a retry (the web build has no offline maps: nothing to read)
    setListFailed(packs === null && offlineSupported());
    setRows(packs ? packs.map((p) => toRow(p)).filter((r): r is Row => !!r) : []);
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const area = useMemo<Bounds | null>(() => {
    const rings = (pens.data ?? []).flatMap((p) => p.polygon.coordinates.map((ring) => ring.map((c) => [c[0], c[1]] as const)));
    const at = (animals.data ?? []).filter((a) => a.lat != null && a.lng != null).map((a) => [a.lng as number, a.lat as number] as const);
    return boundsOf(areaPoints(rings, at)); // the pens, and the animals near them (one wrong fix far away cannot make the area too big)
  }, [pens.data, animals.data]);
  const plan = useMemo(() => (area ? planPack(area) : null), [area]);
  const loaded = !pens.loading && !animals.loading;

  const remove = async (id: string) => {
    stopped.current.add(id);
    replaces.current.delete(id);
    try { await deletePack(id); } catch { /* listed again below, still deletable */ }
    setLive((l) => (l?.id === id ? null : l));
    await refresh();
  };

  const onProgress = (id: string, status: PackStatusLike) => {
    if (stopped.current.has(id)) return;
    if (overrun(status)) { // past a limit of the provider: stop, delete, say so (an old area it was to replace stays)
      setNotice('tooLarge');
      void remove(id);
      return;
    }
    setLive((l) => ({ id, status, paused: false, errored: l?.errored ?? false }));
    if (packUi(status) === 'ready') {
      const old = replaces.current.get(id);
      replaces.current.delete(id);
      // the new area is ready: only now the old copies go
      void (async () => { for (const o of old ?? []) { stopped.current.add(o); try { await deletePack(o); } catch { /* it stays listed and deletable */ } } await refresh(); })();
    }
  };
  const onError = (id: string, _message: string) => {
    if (stopped.current.has(id)) return;
    replaces.current.delete(id); // a failed update never removes the old area
    setNotice('failed');
    setLive((l) => (l && l.id === id ? { ...l, errored: true } : l));
  };

  const start = async () => {
    if (!plan || !plan.ok || starting || (live && !live.errored)) return;
    setStarting(true);
    setNotice(null);
    setLive(null); // a failed attempt is over: the new one starts clean
    try {
      const meta: PackMeta = { app: 'qamqor', name: farm?.farmName ?? t('offline.areaDefault'), createdAt: new Date().toISOString() };
      const id = await createPack({ styleUrl: STYLE_URL, bounds: plan.bounds, minZoom: plan.minZoom, maxZoom: plan.maxZoom, meta }, onProgress, onError);
      stopped.current.delete(id);
      if (decision.kind === 'update') replaces.current.set(id, decision.replace);
      setLive((l) => l ?? { id, status: { state: 'active', percentage: 0, completedResourceCount: 0, requiredResourceCount: 0, completedResourceSize: 0, completedTileCount: 0 }, paused: false, errored: false });
    } catch {
      setNotice('failed');
    } finally {
      setStarting(false);
      void refresh();
    }
  };
  // "Повторить": the failed copy goes and the same save starts again (the native pack of a failed download is not resumed: it is replaced)
  const retry = async (id: string) => {
    await remove(id);
    await start();
  };
  const pause = async () => {
    if (!live) return;
    replaces.current.delete(live.id); // a paused update is not an update any more: the old area stays, the new one can be deleted
    try { await pausePack(live.id); } catch { /* the pack stays; Delete is offered next */ }
    setLive({ ...live, paused: true });
  };

  const shown: Row[] = (rows ?? []).map((r) => (live && live.id === r.id ? toRow({ id: r.id, meta: { app: 'qamqor', name: r.name, createdAt: r.createdAt ?? '' }, bounds: r.bounds, status: live.status }, { errored: live.errored, paused: live.paused }) ?? r : r));
  // a download that FAILED is not running: the button works again at once (the failed row stays, with Retry and Delete)
  const busy = !!live && !live.errored && !shown.some((r) => r.id === live.id && r.ui === 'ready');
  // a pack counts as saved by what it is NOW (shown merges the live status): the one that just finished in this session too
  const decision = area ? decideStart(area, shown.map((r) => ({ id: r.id, bounds: r.bounds, ready: r.ui === 'ready' }))) : { kind: 'save' as const };
  const updating = decision.kind === 'update';
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const word = (ui: PackUi) => t(`offline.state.${ui}` as const);
  const secondary = (text: string, testID?: string) => <Text testID={testID} style={[typography.bodySm, { color: colors.ink2 }]}>{text}</Text>;

  return (
    <View testID="offline-screen" style={{ flex: 1, backgroundColor: colors.surface0, paddingTop: topPad }}>
      {/* the same frame as Settings: the title outside the scroll, both in the centred form column */}
      <View style={columnStyle('form')}>
        <TopBar title={t('offline.title')} onBack={() => navigation.goBack()} backTestID="offline-back" />
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={[{ paddingBottom: 48 }, columnStyle('form')]}>
        <View style={{ paddingHorizontal: 16, paddingTop: 8, rowGap: 16 }}>
          <Text style={typography.body}>{t('offline.lead')}</Text>
          {!offlineSupported() ? <Banner kind="neutral" text={t('offline.unavailable')} /> : null}
          {listFailed ? <Banner testID="offline-list-error" kind="danger" text={t('offline.err.list')} actionLabel={t('common.retry')} onAction={() => void refresh()} /> : null}
          {notice === 'tooLarge' ? <Banner kind="danger" text={t('offline.err.tooLarge', { mb: MAX_BYTES / 1_000_000 })} /> : null}
          {notice === 'failed' ? <Banner kind="danger" text={t('offline.err.failed')} /> : null}
        </View>

        {offlineSupported() ? (
          <>
            {rows === null ? <Text style={[typography.body, { paddingHorizontal: 16 }]}>{t('offline.loading')}</Text> : null}
            {shown.map((r, i) => (
              <View key={r.id}>
                {i > 0 ? <Divider /> : null}
                <View testID="offline-row" style={{ flexDirection: 'row', alignItems: 'center', columnGap: 12, minHeight: 64, paddingVertical: 8, paddingHorizontal: 16 }}>
                  <MapTrifold size={24} color={colors.ink2} weight="regular" />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={typography.bodyL}>{r.name}</Text>
                    {secondary([word(r.ui), r.bytes > 0 ? t('offline.mb', { n: mb(r.bytes) }) : null, r.createdAt ? fmt.stamp(r.createdAt) : null].filter(Boolean).join(' · '), 'offline-row-meta')}
                    {live && live.id === r.id && r.ui === 'downloading' ? <Text testID="offline-progress" accessibilityLiveRegion="polite" style={typography.bodySm}>{t('offline.progress', { pct: Math.round(live.status.percentage), tiles: live.status.completedTileCount })}</Text> : null}
                  </View>
                  {live && live.id === r.id && r.ui === 'downloading'
                    ? <Button testID="offline-pause" size="sm" variant="tonal" label={t('offline.pause')} onPress={() => void pause()} style={ROW_BUTTON} />
                    : r.ui === 'failed' && allowed && plan && plan.ok ? (
                      <>
                        <Button testID="offline-retry" size="sm" variant="tonal" label={t('common.retry')} disabled={busy || starting} onPress={() => void retry(r.id)} style={ROW_BUTTON} />
                        <Button testID="offline-delete" size="sm" variant="danger" label={t('offline.delete')} onPress={() => setConfirmId(r.id)} style={ROW_BUTTON} />
                      </>
                    )
                    : <Button testID="offline-delete" size="sm" variant="danger" label={t('offline.delete')} onPress={() => setConfirmId(r.id)} style={ROW_BUTTON} />}
                </View>
              </View>
            ))}

            <View style={{ paddingHorizontal: 16, paddingTop: shown.length > 0 ? 24 : 8, rowGap: 12 }}>
              {!loaded ? <Text style={typography.body}>{t('offline.loading')}</Text> : null}
              {loaded && !plan ? <Text testID="offline-noarea" style={typography.body}>{t('offline.noArea')}</Text> : null}
              {plan && plan.ok ? (
                <>
                  <Text testID="offline-estimate" style={typography.bodyL}>{t('offline.fits')}</Text>
                </>
              ) : null}
              {plan && !plan.ok ? (
                <Text testID="offline-toobig" style={typography.bodyL}>{plan.reason === 'tooBig' ? t('offline.tooBig') : t('offline.noArea')}</Text>
              ) : null}
              {plan && plan.ok && updating ? <Text testID="offline-update-note" style={[typography.bodySm, { color: colors.ink2 }]}>{t('offline.updateNote')}</Text> : null}
              {allowed ? (
                <Button testID="offline-start" block label={updating ? t('offline.update') : t('offline.start')} loading={starting} disabled={!plan || !plan.ok || busy} onPress={() => void start()} />
              ) : (
                <Text testID="offline-disabled" style={[typography.bodySm, { color: colors.ink2 }]}>{t('offline.noPolicy')}</Text>
              )}
              {plan && plan.ok ? <Text style={[typography.bodySm, { color: colors.ink2 }]}>{t('offline.sizeNote', { mb: MAX_BYTES / 1_000_000 })}</Text> : null}
              <Text style={[typography.bodySm, { color: colors.ink2 }]}>{t('offline.attribution')}</Text>
            </View>
          </>
        ) : null}
      </ScrollView>
      <Dialog
        visible={confirmId !== null}
        testID="offline-delete-dialog"
        title={t('offline.del.t')}
        onClose={() => setConfirmId(null)}
        actions={
          <>
            <Button testID="offline-delete-cancel" size="sm" variant="text" label={t('common.cancel')} onPress={() => setConfirmId(null)} />
            <Button testID="offline-delete-confirm" size="sm" variant="dangerFilled" label={t('offline.delete')} onPress={() => { const id = confirmId; setConfirmId(null); if (id) void remove(id); }} />
          </>
        }
      >
        <Text style={[typography.body, { color: colors.ink2 }]}>{t('offline.del.body')}</Text>
      </Dialog>
    </View>
  );
};
