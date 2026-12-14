import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../services/api';
import { createAlertHistory, type AlertHistory, type AlertHistorySnapshot } from '../services/alertHistory';
import type { AlertItem } from '../types';

export type AlertsSnapshot = AlertHistorySnapshot<AlertItem>;

const EMPTY: AlertsSnapshot = { items: [], next: null, loading: null, refreshError: null, moreError: null, loop: false, loaded: false };

/**
 * One history instance per `key` (user id + farm id). Rows of another key are never returned: until the new instance
 * reports, the snapshot is empty, so a farm change cannot show the previous farm's alerts.
 */
export function useAlertHistory(key: string) {
  const [state, setState] = useState<{ key: string; snap: AlertsSnapshot }>({ key, snap: EMPTY });
  const ref = useRef<{ key: string; history: AlertHistory<AlertItem> } | null>(null);

  useEffect(() => {
    const history = createAlertHistory<AlertItem>((cursor) => api.getAlertsPage(cursor), (snap) => setState({ key, snap }));
    ref.current = { key, history };
    setState({ key, snap: EMPTY });
    return () => {
      history.dispose();
      if (ref.current?.history === history) ref.current = null;
    };
  }, [key]);

  const refresh = useCallback((opts?: { reset?: boolean }) => ref.current?.history.refresh(opts) ?? Promise.resolve(), []);
  /** Binds to the instance that is current NOW: after a farm change a late answer reaches a disposed instance and is dropped. */
  const bind = useCallback(() => {
    const history = ref.current?.history;
    return {
      update: (item: AlertItem) => history?.update(item),
      refresh: () => history?.refresh() ?? Promise.resolve(),
    };
  }, []);
  const more = useCallback(() => ref.current?.history.more() ?? Promise.resolve(), []);
  return { snap: state.key === key ? state.snap : EMPTY, refresh, more, bind };
}
