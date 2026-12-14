// One cancellable request attempt (login / register), without React or Expo.
// - a newer run, cancel() or dispose cancels the earlier one: its answer, success or failure, is never delivered;
// - after `wakingMs` without an answer onWaking fires (a cold server needs up to a minute);
// - after `timeoutMs` the request is aborted and onError is told it timed out.
// The caller decides what an answer does; this module only guarantees that a stale one does nothing.

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(h: unknown): void;
}
const realTimers: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

export interface Handlers<T> {
  onWaking(): void;
  onSuccess(value: T): void;
  onError(error: unknown, timedOut: boolean): void;
}

export interface AttemptRunner {
  run<T>(fn: (signal: AbortSignal) => Promise<T>, h: Handlers<T>): void;
  /** drops the pending attempt: nothing is delivered for it */
  cancel(): void;
  pending(): boolean;
}

export const WAKING_MS = 6000;
export const TIMEOUT_MS = 60000;

export function createAttemptRunner(opts: { timers?: Timers; wakingMs?: number; timeoutMs?: number } = {}): AttemptRunner {
  const timers = opts.timers ?? realTimers;
  const wakingMs = opts.wakingMs ?? WAKING_MS;
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  let gen = 0;
  let live: { ctl: AbortController; waking: unknown; timeout: unknown } | null = null;

  function drop() {
    gen++;
    if (!live) return;
    timers.clear(live.waking);
    timers.clear(live.timeout);
    live.ctl.abort();
    live = null;
  }

  return {
    run(fn, h) {
      drop();
      const my = gen;
      const ctl = new AbortController();
      const me = {
        ctl,
        waking: timers.set(() => {
          if (my === gen) h.onWaking();
        }, wakingMs),
        // terminal: the attempt is invalidated first (a late success or the abort error is then ignored), then reported once
        timeout: timers.set(() => {
          if (my !== gen) return;
          drop();
          h.onError(new Error('timeout'), true);
        }, timeoutMs),
      };
      live = me;
      const finish = () => {
        timers.clear(me.waking);
        timers.clear(me.timeout);
        if (live === me) live = null;
      };
      let p: Promise<unknown>;
      try {
        p = fn(ctl.signal);
      } catch (e) {
        p = Promise.reject(e);
      }
      p.then(
        (v) => {
          if (my !== gen) return;
          finish();
          h.onSuccess(v as never);
        },
        (e) => {
          if (my !== gen) return;
          finish();
          h.onError(e, false);
        },
      );
    },
    cancel: drop,
    pending: () => live !== null,
  };
}
