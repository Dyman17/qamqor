// The request state machine behind useLoad (no React, so node --test runs exactly this code).
// Data, failure and loading change together and only for the NEWEST request: an older completion (success or failure) that
// arrives late is ignored completely, it neither replaces newer data nor clears `loading` of a request still running.
export interface LoadState<T> {
  data: T | null;
  failure: unknown;
  failed: boolean;
  loading: boolean;
}

export interface Loader<T> {
  state(): LoadState<T>;
  reload(): Promise<void>;
  /** the data belongs to something else now (another account, farm or entity): forget it and drop every request in flight */
  reset(): void;
  /** after this no completion changes the state (unmounted) */
  dispose(): void;
}

/** what a loaded value belongs to: the account, the farm and, for a detail screen, the entity id. Data of another scope is never shown. */
export const loadScope = (userId: string | null, farmId: string | null, key?: string | null): string => `${userId ?? ''}|${farmId ?? ''}|${key ?? ''}`;

export const EMPTY_LOADING = Object.freeze({ data: null, failure: null, failed: false, loading: true }) as LoadState<never>;

export function createLoader<T>(fn: () => Promise<T>, onState: (s: LoadState<T>) => void): Loader<T> {
  let state: LoadState<T> = { data: null, failure: null, failed: false, loading: true };
  let seq = 0;
  let disposed = false;
  const set = (patch: Partial<LoadState<T>>) => {
    if (disposed) return;
    state = { ...state, ...patch };
    onState(state);
  };
  return {
    state: () => state,
    dispose() {
      disposed = true;
    },
    reset() {
      seq++; // a request still in flight belongs to the old scope: its completion is ignored
      set({ data: null, failure: null, failed: false, loading: true });
    },
    async reload() {
      const mine = ++seq;
      set({ loading: true });
      try {
        const data = await fn();
        if (mine !== seq) return;
        set({ data, failed: false, failure: null, loading: false });
      } catch (e) {
        if (mine !== seq) return;
        set({ failure: e, failed: true, loading: false });
      }
    },
  };
}
