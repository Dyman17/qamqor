// The phone side of the saved areas: MapLibre's OfflineManager, loaded on first use. Every call is guarded.
// The limits of the provider (tiles, MB) are enforced by the callers with src/offline/limits.ts; the 4 parallel requests and the
// User-Agent are native (plugins/withOfflineHttpPolicy.js).
import { Platform } from 'react-native';
import type { Bounds } from './limits';
import type { PackStatusLike, PackMeta } from './packState';

type Lib = typeof import('@maplibre/maplibre-react-native');
let lib: Promise<Lib | null> | null = null;
const load = (): Promise<Lib | null> => {
  if (Platform.OS !== 'android') return Promise.resolve(null);
  if (!lib) lib = import('@maplibre/maplibre-react-native').then((m) => m, () => null);
  return lib;
};

export const offlineSupported = (): boolean => Platform.OS === 'android';

export interface SavedPack { id: string; meta: unknown; bounds: Bounds; status: PackStatusLike | null }
export type Listener = (id: string, status: PackStatusLike) => void;
export type ErrorListener = (id: string, message: string) => void;

export async function listPacks(): Promise<SavedPack[] | null> {
  const m = await load();
  if (!m) return null;
  try {
    const packs = await m.OfflineManager.getPacks();
    return await Promise.all(packs.map(async (p) => ({ id: p.id, meta: p.metadata, bounds: p.bounds as Bounds, status: await p.status().catch(() => null) })));
  } catch {
    return null;
  }
}

/** setTileCountLimit is NOT used: in MapLibre Native it is shared by all packs of the database and would block a second area. The limits are ours (limits.ts). */
export async function createPack(opts: { styleUrl: string; bounds: Bounds; minZoom: number; maxZoom: number; meta: PackMeta }, onProgress: Listener, onError: ErrorListener): Promise<string> {
  const m = await load();
  if (!m) throw new Error('offline maps are not available here');
  const pack = await m.OfflineManager.createPack(
    { mapStyle: opts.styleUrl, bounds: opts.bounds, minZoom: opts.minZoom, maxZoom: opts.maxZoom, metadata: opts.meta as unknown as Record<string, unknown> },
    (p, s) => onProgress(p.id, s as PackStatusLike),
    (p, e) => onError(p.id, e.message),
  );
  return pack.id;
}

export async function pausePack(id: string): Promise<void> {
  const m = await load();
  if (!m) return;
  const p = (await m.OfflineManager.getPacks()).find((x) => x.id === id);
  await p?.pause();
}

export async function resumePack(id: string): Promise<void> {
  const m = await load();
  if (!m) return;
  const p = (await m.OfflineManager.getPacks()).find((x) => x.id === id);
  await p?.resume();
}

/** pause first (there is no cancel), then delete */
export async function deletePack(id: string): Promise<void> {
  const m = await load();
  if (!m) return;
  try { await pausePack(id); } catch { /* deleting is what matters */ }
  await m.OfflineManager.deletePack(id);
}
