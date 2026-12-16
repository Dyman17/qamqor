// Polling of the screen data (design v5, next.md section 5). Pure: the timers are injected, node --test runs this code.
// One request at a time (the next wait starts when the previous request is over, so two never overlap), 30 s between calls,
// and after failures the wait doubles up to 2 minutes; the first success brings it back to 30 s.

export const POLL_MS = 30_000;
export const POLL_MAX_MS = 120_000;

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

/** the wait before the next call after `fails` failures in a row */
export const pollDelay = (fails: number, base = POLL_MS, max = POLL_MAX_MS): number => Math.min(max, base * 2 ** Math.max(0, fails));

export interface Poller {
  start(): void;
  stop(): void;
  /** a request is on its way now */
  busy(): boolean;
}

/** `tick` returns true on success. A tick that throws counts as a failure. After stop() no new tick starts and a late answer schedules nothing. */
export function createPoller(tick: () => Promise<boolean>, timers: Timers = { set: (f, ms) => setTimeout(f, ms), clear: (h) => clearTimeout(h as never) }, base = POLL_MS, max = POLL_MAX_MS): Poller {
  let handle: unknown = null;
  let running = false;
  let inflight = false;
  let fails = 0;
  let gen = 0;

  const schedule = () => {
    if (!running) return;
    const mine = gen;
    handle = timers.set(async () => {
      handle = null;
      if (!running || mine !== gen || inflight) return;
      inflight = true;
      let ok = false;
      try {
        ok = await tick();
      } catch {
        ok = false;
      }
      if (mine !== gen) return; // stopped (and maybe started again) while the request was on its way
      inflight = false;
      fails = ok ? 0 : fails + 1;
      schedule();
    }, pollDelay(fails, base, max));
  };

  return {
    start() {
      if (running) return;
      running = true;
      gen++;
      inflight = false; // a request of a stopped run may never answer; it must not block this run
      fails = 0;
      schedule();
    },
    stop() {
      running = false;
      gen++;
      inflight = false;
      if (handle !== null) timers.clear(handle);
      handle = null;
    },
    busy: () => inflight,
  };
}
