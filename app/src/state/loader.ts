// The request state machine behind useLoad (no React, so node --test runs exactly this code).
// Data, failure and loading change together and only for the NEWEST request: an older completion (success or failure) that
// arrives late is ignored completely, it neither replaces newer data nor clears `loading` of a request still running.
export interface LoadState<T> {
  data: T | null;
  failure: unknown;
  failed: boolean;
  loading: boolean;
  /** epoch ms (this device's clock) of the last SUCCESSFUL answer in this scope; absent until one arrives */
  okAt?: number | null;
  /** epoch ms of the first failure since that answer; null / absent = the last attempt succeeded */
  failedSince?: number | null;
  /** present ONLY while `data` comes from the device snapshot of an earlier successful sync (not from the server now) */
  snapshot?: { syncedAt: number };
}

/** Optional private offline snapshot of what the request returns. `begin()` is called when a request starts and returns what the
 *  write needs to know about that moment (null = no snapshot for this request); `write` is called only for the newest request. */
export interface LoaderSnapshot<T> {
  begin(): unknown;
  write(token: unknown, data: T): void;
  read(): Promise<{ data: T; syncedAt: number } | null>;
}

/** A failure after which the device snapshot may be offered: no answer at all (no connection) or a server fault.
 *  A refused request (401, 403, 404, 4xx) is a real answer: nothing from a snapshot stands in for it. */
export function isOfflineFailure(e: unknown): boolean {
  const status = typeof e === 'object' && e !== null ? (e as { status?: unknown }).status : undefined;
  return typeof status !== 'number' || status >= 500;
}

export interface Loader<T> {
  state(): LoadState<T>;
  /** `quiet`: a background refresh, `loading` stays as it is (no spinner, no skeleton) */
  reload(opts?: { quiet?: boolean }): Promise<void>;
  /** the data belongs to something else now (another account, farm or entity): forget it and drop every request in flight */
  reset(): void;
  /** after this no completion changes the state (unmounted) */
  dispose(): void;
}

/** what a loaded value belongs to: the account, the farm and, for a detail screen, the entity id. Data of another scope is never shown. */
export const loadScope = (userId: string | null, farmId: string | null, key?: string | null): string => `${userId ?? ''}|${farmId ?? ''}|${key ?? ''}`;

export const EMPTY_LOADING = Object.freeze({ data: null, failure: null, failed: false, loading: true }) as LoadState<never>;

/** `scopeOf` names what a request is for; a state change is reported with the scope captured when its request STARTED. */
export function createLoader<T>(fn: () => Promise<T>, onState: (s: LoadState<T>, scope: string) => void, scopeOf: () => string = () => '', snap?: LoaderSnapshot<T>, clock: () => number = Date.now): Loader<T> {
  let state: LoadState<T> = { data: null, failure: null, failed: false, loading: true };
  let seq = 0;
  let disposed = false;
  const set = (patch: Omit<Partial<LoadState<T>>, 'snapshot'> & { snapshot?: LoadState<T>['snapshot'] | null }, scope: string) => {
    if (disposed) return;
    const { snapshot, ...rest } = patch;
    state = { ...state, ...rest };
    if (snapshot === null) delete state.snapshot;
    else if (snapshot) state.snapshot = snapshot;
    onState(state, scope);
  };
  return {
    state: () => state,
    dispose() {
      disposed = true;
    },
    reset() {
      seq++; // a request still in flight belongs to the old scope: its completion is ignored
      if (disposed) return;
      state = { data: null, failure: null, failed: false, loading: true }; // no time, no snapshot: it all belonged to the old scope
      onState(state, scopeOf());
    },
    async reload(opts) {
      const mine = ++seq;
      const scope = scopeOf();
      let token: unknown = null;
      try {
        token = snap ? snap.begin() : null;
      } catch {
        token = null;
      }
      if (!opts?.quiet) set({ loading: true }, scope);
      try {
        const data = await fn();
        if (mine !== seq) return;
        set({ data, failed: false, failure: null, loading: false, snapshot: null, okAt: clock(), failedSince: null }, scope);
        if (snap && token !== null) {
          try {
            snap.write(token, data); // only the newest request of this scope gets here; a failed write is the store's to report
          } catch {
            /* a snapshot problem never turns a good load into a failed one */
          }
        }
      } catch (e) {
        if (mine !== seq) return;
        // nothing live to show and no answer from the server: offer the device snapshot, marked as such
        if (snap && state.data === null && isOfflineFailure(e)) {
          let saved: { data: T; syncedAt: number } | null = null;
          try {
            saved = await snap.read();
          } catch {
            saved = null;
          }
          if (mine !== seq) return; // the scope changed or a newer request started while the snapshot was read
          if (saved) {
            set({ data: saved.data, failure: e, failed: true, loading: false, snapshot: { syncedAt: saved.syncedAt }, failedSince: state.failedSince ?? clock() }, scope);
            return;
          }
        }
        set({ failure: e, failed: true, loading: false, failedSince: state.failedSince ?? clock() }, scope);
      }
    },
  };
}
