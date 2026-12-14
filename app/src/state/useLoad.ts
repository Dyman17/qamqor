import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from '../services/errors';
import { useI18n } from '../i18n/provider';

/** Loads data on mount and on every screen focus (pass navigation); exposes loading/error/reload. */
export function useLoad<T>(fn: () => Promise<T>, navigation?: any) {
  const [data, setData] = useState<T | null>(null);
  const { t } = useI18n();
  // the raw error is kept and turned into text at render time, so a language switch re-words it
  const [failure, setFailure] = useState<unknown>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const fnRef = useRef(fn);
  fnRef.current = fn;

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setData(await fnRef.current());
      setFailed(false);
    } catch (e) {
      setFailure(e);
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    reload();
    if (!navigation?.addListener) return;
    return navigation.addListener('focus', reload);
  }, [reload, navigation]);

  const error = failed ? errorText(failure, t) : null;
  return { data, error, loading, reload };
}
