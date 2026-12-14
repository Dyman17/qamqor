import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from '../services/errors';
import { useI18n } from '../i18n/provider';
import { useSession } from './session';
import { createLoader, EMPTY_LOADING, loadScope, type LoadState, type Loader } from './loader';

/** Loads data on mount and on every screen focus (pass navigation); exposes loading/error/reload.
 *  Data, failure and loading move together, only for the newest request (see loader.ts).
 *  The data is scoped to the account + farm (+ `key`, the entity id of a detail screen): when any of them changes the old
 *  data is not shown for even one render, requests in flight are dropped and the load starts again. */
export function useLoad<T>(fn: () => Promise<T>, navigation?: any, key?: string | null) {
  const { t } = useI18n();
  const { user, farmId } = useSession();
  const scope = loadScope(user?.id ?? null, farmId, key);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const [held, setHeld] = useState<{ scope: string; s: LoadState<T> }>({ scope, s: { data: null, failure: null, failed: false, loading: true } });
  const loaderRef = useRef<Loader<T> | null>(null);
  if (!loaderRef.current) loaderRef.current = createLoader<T>(() => fnRef.current(), (s, sc) => setHeld({ scope: sc, s }), () => scopeRef.current);
  const loader = loaderRef.current;

  const reload = useCallback(() => loader.reload(), [loader]);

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
  return { data: s.data, error, loading: s.loading, reload };
}
