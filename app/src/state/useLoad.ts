import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from '../services/errors';
import { useI18n } from '../i18n/provider';
import { useSession } from './session';
import { createLoader, EMPTY_LOADING, loadScope, type LoadState, type Loader, type LoaderSnapshot } from './loader';
import { offline } from './offline';
import { writeTarget, type Ident, type SnapshotKind } from './offlineSnapshot';
import type { LoadMeta } from './freshness';

/** Loads data on mount and on every screen focus (pass navigation); exposes loading/error/reload.
 *  Data, failure and loading move together, only for the newest request (see loader.ts).
 *  The data is scoped to the account + farm (+ `key`, the entity id of a detail screen): when any of them changes the old
 *  data is not shown for even one render, requests in flight are dropped and the load starts again.
 *  `opts.snapshot`: keep the last successful answer as a private encrypted snapshot on the device (Android only) and, when the
 *  server cannot be reached and nothing live is on screen, offer that snapshot MARKED as such (`snapshot.syncedAt`). */
export function useLoad<T>(fn: () => Promise<T>, navigation?: any, key?: string | null, opts?: { snapshot?: SnapshotKind }) {
  const { t } = useI18n();
  const { user, farmId, dataMode } = useSession();
  const kind = opts?.snapshot ?? null;
  const identRef = useRef<Ident>({ userId: null, farmId: null, mode: null });
  identRef.current = { userId: user?.id ?? null, farmId, mode: dataMode };
  const [saveFailed, setSaveFailed] = useState(false);
  const scope = loadScope(user?.id ?? null, farmId, key);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const [held, setHeld] = useState<{ scope: string; s: LoadState<T> }>({ scope, s: { data: null, failure: null, failed: false, loading: true } });
  const loaderRef = useRef<Loader<T> | null>(null);
  if (!loaderRef.current) {
    let snap: LoaderSnapshot<T> | undefined;
    if (offline && kind) {
      const store = offline;
      snap = {
        begin: () => ({ ...identRef.current }),
        write(start, data) {
          if (data === null || data === undefined) return; // e.g. an old server without /gateways: nothing to keep
          const target = writeTarget(start as Ident, identRef.current);
          if (!target) return;
          void store.write(target.scope, target.mode, kind, data).then((r) => {
            if (r !== 'skipped') setSaveFailed(r === 'failed');
          });
        },
        async read() {
          const id = identRef.current;
          if (!id.userId || !id.farmId) return null;
          const r = await store.read({ userId: id.userId, farmId: id.farmId }, id.mode, kind);
          return r ? { data: r.data as T, syncedAt: r.syncedAt } : null;
        },
      };
    }
    loaderRef.current = createLoader<T>(() => fnRef.current(), (s, sc) => setHeld({ scope: sc, s }), () => scopeRef.current, snap);
  }
  const loader = loaderRef.current;

  const reload = useCallback(() => loader.reload(), [loader]);
  /** a background refresh for the poller: no spinner; true when it succeeded */
  const poll = useCallback(async () => {
    await loader.reload({ quiet: true });
    return !loader.state().failed;
  }, [loader]);

  useEffect(() => {
    loader.reset();
    void loader.reload();
    const off = navigation?.addListener ? navigation.addListener('focus', () => void loader.reload()) : undefined;
    return () => {
      off?.();
    };
  }, [loader, navigation, scope]);

  // a value held for another scope is never exposed
  const s: LoadState<T> = held.scope === scope ? held.s : (EMPTY_LOADING as LoadState<T>);
  // the raw error is kept and turned into text at render time, so a language switch re-words it
  const error = s.failed ? errorText(s.failure, t) : null;
  // what the screen may say about how fresh the data is (state/freshness.ts)
  const meta: LoadMeta = { okAt: s.okAt ?? null, failedSince: s.failedSince ?? null, snapshotAt: s.snapshot?.syncedAt ?? null, hasData: s.data !== null };
  return { data: s.data, error, loading: s.loading, reload, poll, snapshot: s.snapshot ?? null, snapshotSaveFailed: saveFailed, meta };
}
