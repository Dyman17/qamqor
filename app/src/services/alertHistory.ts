// Page-by-page alert history (no RN imports, so node --test can run it). Unlike loadAllPages there is no hidden cap:
// the user pulls older pages with more() until the server says there is no next cursor.
import type { PageResult } from './paging';

export interface AlertHistorySnapshot<T> {
  items: T[];
  /** cursor of the next (older) page; null = the server has nothing more */
  next: string | null;
  loading: 'initial' | 'refresh' | 'more' | null;
  /** the last refresh failed (the old list is kept and may be stale); cleared only by a successful refresh */
  refreshError: unknown;
  /** the last continuation failed; cleared by a successful continuation or refresh */
  moreError: unknown;
  /** the server returned an already used cursor: the history is NOT fully loaded; refresh({ reset: true }) starts over */
  loop: boolean;
  /** the first page has been loaded at least once */
  loaded: boolean;
}

export interface AlertHistory<T> {
  /**
   * Re-walks the log from the first page along fresh cursors until as many pages are loaded as before (plus at most
   * one page if the previously last row is still missing; stops at next = null). The snapshot is replaced only when
   * the whole walk succeeded; on any failure the old snapshot stays and `refreshError` is set. The first load and
   * `reset: true` load one page.
   */
  refresh(opts?: { reset?: boolean }): Promise<void>;
  /** Replaces the row with the same id in place (the server's answer to a status change); an unknown id is ignored. */
  update(item: T): void;
  more(): Promise<void>;
  dispose(): void;
  snapshot(): AlertHistorySnapshot<T>;
}

export function createAlertHistory<T extends { id: string }>(
  fetchPage: (cursor: string | null) => Promise<PageResult<T>>,
  onChange: (s: AlertHistorySnapshot<T>) => void,
): AlertHistory<T> {
  let snap: AlertHistorySnapshot<T> = { items: [], next: null, loading: null, refreshError: null, moreError: null, loop: false, loaded: false };
  let generation = 0;
  let disposed = false;
  /** cursors whose page has been loaded successfully (this walk / this history) */
  let used = new Set<string>();
  /** pages behind `snap.items` */
  let pages = 0;
  /** update() calls that arrived while a request was in flight: laid over the page data by id before publishing */
  let overlay = new Map<string, T>();
  const applyOverlay = (items: T[]) => (overlay.size ? items.map((x) => overlay.get(x.id) ?? x) : items);

  const set = (patch: Partial<AlertHistorySnapshot<T>>) => {
    snap = { ...snap, ...patch };
    if (!disposed) onChange(snap);
  };

  async function refresh(opts?: { reset?: boolean }) {
    if (disposed) return;
    const gen = ++generation;
    const keepPlace = !opts?.reset && snap.loaded;
    const target = keepPlace ? Math.max(1, pages) : 1;
    const lastId = keepPlace && snap.items.length ? snap.items[snap.items.length - 1].id : null;
    overlay = new Map();
    set({ loading: snap.loaded ? 'refresh' : 'initial' });
    try {
      let items: T[] = [];
      const walked = new Set<string>();
      let cursor: string | null = null;
      let next: string | null = null;
      let loop = false;
      let count = 0;
      let extra = false;
      for (;;) {
        const r = await fetchPage(cursor);
        if (gen !== generation) return;
        count++;
        if (cursor) walked.add(cursor);
        items = dedupe(items, r.data);
        next = r.next;
        if (!next) break;
        if (walked.has(next)) {
          loop = true;
          break;
        }
        if (count < target) {
          cursor = next;
          continue;
        }
        if (lastId !== null && !extra && !items.some((x) => x.id === lastId)) {
          extra = true;
          cursor = next;
          continue;
        }
        break;
      }
      used = walked;
      pages = count;
      set({ items: applyOverlay(items), next, loop, loaded: true, loading: null, refreshError: null, moreError: null });
      overlay = new Map();
    } catch (e) {
      if (gen !== generation) return;
      overlay = new Map();
      set({ loading: null, refreshError: e ?? new Error('refresh failed') });
    }
  }

  async function more() {
    const cursor = snap.next;
    if (disposed || snap.loading !== null || !snap.loaded || !cursor || snap.loop) return;
    const gen = generation;
    overlay = new Map();
    set({ loading: 'more' }); // the lock is taken synchronously, before the first await
    try {
      const r = await fetchPage(cursor);
      if (gen !== generation) return;
      used.add(cursor);
      pages++;
      set({ items: applyOverlay(dedupe(snap.items, r.data)), next: r.next, loading: null, moreError: null, loop: !!r.next && used.has(r.next) });
      overlay = new Map();
    } catch (e) {
      if (gen !== generation) return;
      overlay = new Map();
      set({ loading: null, moreError: e ?? new Error('more failed') });
    }
  }

  return {
    refresh,
    more,
    update(item) {
      if (disposed || !snap.items.some((x) => x.id === item.id)) return;
      if (snap.loading !== null) overlay.set(item.id, item); // an older page copy must not overwrite it
      set({ items: snap.items.map((x) => (x.id === item.id ? item : x)) });
    },
    dispose() {
      disposed = true;
      generation++;
    },
    snapshot: () => snap,
  };
}

/** Appends `add` to `base` in server order; a row with a known id replaces the old one in place. */
function dedupe<T extends { id: string }>(base: T[], add: T[]): T[] {
  const byId = new Map<string, T>();
  for (const x of base) byId.set(x.id, x);
  for (const x of add) byId.set(x.id, x);
  return [...byId.values()];
}
