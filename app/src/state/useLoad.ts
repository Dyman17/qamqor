import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from '../services/errors';
import { useI18n } from '../i18n/provider';
import { createLoader, type LoadState, type Loader } from './loader';

/** Loads data on mount and on every screen focus (pass navigation); exposes loading/error/reload.
 *  Data, failure and loading move together, only for the newest request (see loader.ts). */
export function useLoad<T>(fn: () => Promise<T>, navigation?: any) {
  const { t } = useI18n();
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const [s, setS] = useState<LoadState<T>>({ data: null, failure: null, failed: false, loading: true });
  const loaderRef = useRef<Loader<T> | null>(null);
  if (!loaderRef.current) loaderRef.current = createLoader<T>(() => fnRef.current(), setS);
  const loader = loaderRef.current;

  const reload = useCallback(() => loader.reload(), [loader]);

  useEffect(() => {
    void loader.reload();
    const off = navigation?.addListener ? navigation.addListener('focus', () => void loader.reload()) : undefined;
    return () => {
      off?.();
    };
  }, [loader, navigation]);

  // the raw error is kept and turned into text at render time, so a language switch re-words it
  const error = s.failed ? errorText(s.failure, t) : null;
  return { data: s.data, error, loading: s.loading, reload };
}
