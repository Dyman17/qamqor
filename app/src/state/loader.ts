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
  /** after this no completion changes the state (unmounted) */
  dispose(): void;
}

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
