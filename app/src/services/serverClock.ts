// The phone's clock against the server's. Every answer carries a `Date` header; the difference (smoothed) lets the app judge "how old is this
// position" by the SERVER's time: a phone whose clock is minutes off would otherwise mark every collar silent (or fresh). No React or RN import:
// node --test runs this code.

/** a skew above this is worth telling the person about */
export const SKEW_WARN_MS = 2 * 60_000;
const ALPHA = 0.3; // weight of a new sample in the smoothed value
const MAX_RTT_MS = 10_000; // a slower answer says little about the time of the server

export interface ServerClock {
  /** the server's time now, by the phone's clock plus the smoothed difference */
  now(): number;
  /** server minus phone, in ms (0 until the first answer) */
  skewMs(): number;
  /** feed one answer: its Date header, and the phone's clock when the request left and when the answer came */
  observe(dateHeader: string | null | undefined, sentAt: number, receivedAt: number): void;
  /** |skew| above SKEW_WARN_MS */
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
    wrong: () => Math.abs(skew) > SKEW_WARN_MS,
    observe(h, sentAt, receivedAt) {
      if (!h) return;
      const date = Date.parse(h);
      const rtt = receivedAt - sentAt;
      if (!Number.isFinite(date) || !(rtt >= 0) || rtt > MAX_RTT_MS) return;
      // the header has whole seconds (cut, not rounded) and was made about half a round trip before the answer came
      const sample = date + 500 + rtt / 2 - receivedAt;
      skew = seen ? skew + ALPHA * (sample - skew) : sample;
      seen = true;
      const w = Math.abs(skew) > SKEW_WARN_MS;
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
