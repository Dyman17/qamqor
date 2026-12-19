// The phone's clock against the server's. Every answer carries a `Date` header; the difference (smoothed) lets the app judge "how old is this
// position" by the SERVER's time: a phone whose clock is minutes off would otherwise mark every collar silent (or fresh). No React or RN import:
// node --test runs this code.

/** a skew above this turns the warning on; it turns off only below SKEW_CLEAR_MS (no flicker around the line) */
export const SKEW_WARN_MS = 2 * 60_000;
export const SKEW_CLEAR_MS = 90_000;
const ALPHA = 0.3; // weight of a new sample in the smoothed value
const MAX_RTT_MS = 10_000; // a slower answer says little about the time of the server: not used at all
const GOOD_RTT_MS = 3_000; // a slower one than this is used only while there is no sample yet
const MAX_HALF_RTT_MS = 1_500; // the correction for the way of the answer is capped

export interface ServerClock {
  /** the server's time now, by the phone's clock plus the smoothed difference */
  now(): number;
  /** server minus phone, in ms (0 until the first answer) */
  skewMs(): number;
  /** feed one answer: its Date header, and the phone's clock when the request left and when the answer came */
  observe(dateHeader: string | null | undefined, sentAt: number, receivedAt: number): void;
  /** on above SKEW_WARN_MS, off below SKEW_CLEAR_MS (hysteresis) */
  wrong(): boolean;
  subscribe(fn: () => void): () => void;
}

export function createServerClock(phoneNow: () => number = () => Date.now()): ServerClock {
  let skew = 0;
  let seen = false;
  let wasWrong = false;
  const subs = new Set<() => void>();
  return {
    now: () => phoneNow() + skew,
    skewMs: () => skew,
    wrong: () => wasWrong,
    observe(h, sentAt, receivedAt) {
      if (!h) return;
      const date = Date.parse(h);
      const rtt = receivedAt - sentAt;
      if (!Number.isFinite(date) || !(rtt >= 0) || rtt > MAX_RTT_MS) return;
      if (seen && rtt > GOOD_RTT_MS) return; // prefer good samples
      // the header has whole seconds (cut, not rounded) and was made about half a round trip before the answer came
      const sample = date + 500 + Math.min(rtt / 2, MAX_HALF_RTT_MS) - receivedAt;
      skew = seen ? skew + ALPHA * (sample - skew) : sample;
      seen = true;
      const a = Math.abs(skew);
      const w = wasWrong ? a >= SKEW_CLEAR_MS : a > SKEW_WARN_MS;
      if (w !== wasWrong) {
        wasWrong = w;
        subs.forEach((f) => f());
      }
    },
    subscribe(fn) {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
  };
}

/** the one clock of the app, fed by HttpCore */
export const serverClock = createServerClock();
export const serverNow = (): number => serverClock.now();
