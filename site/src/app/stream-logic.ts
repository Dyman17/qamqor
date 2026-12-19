/** Pure decisions of the live stream, kept apart from fetch/DOM so they can be tested. */
export const WAKE_DEBOUNCE_MS = 1000;
export const FRESH_BYTES_MS = 20000;
export const HEALTHY_MS = 30000;
export const MIN_ATTEMPT_GAP_MS = 5000;

export interface WakeState {
  dead: boolean; // fatal 401: the session logic takes over, the stream never comes back by itself
  blockedUntil: number; // 403 / 429 backoff in force
  lastWakeAt: number;
  running: boolean;
  lastByteAt: number; // 0: nothing received on the current connection
  fails: number; // connections in a row that were not healthy: the server is failing, the backoff stays in charge
  lastAttemptAt: number; // start of the latest connection attempt
}
export type WakeAction = 'ignore' | 'refetch' | 'reconnect';

/** What to do when the tab becomes visible, the network returns or the page comes back from the bfcache. */
export function wakeDecision(s: WakeState, now: number): WakeAction {
  if (s.dead) return 'ignore';
  if (now - s.lastWakeAt < WAKE_DEBOUNCE_MS) return 'ignore'; // pageshow + visibilitychange arrive together
  if (s.blockedUntil > now) return 'refetch'; // respect the server's backoff: refresh the data, not the stream
  if (s.running && s.lastByteAt > 0 && now - s.lastByteAt < FRESH_BYTES_MS) return 'refetch'; // a healthy stream is left alone
  if (s.fails > 0 || now - s.lastAttemptAt < MIN_ATTEMPT_GAP_MS) return 'refetch'; // never speed up a failing or just-tried connection
  return 'reconnect';
}

/** A connection that delivered any bytes (messages, comments, keepalives) or lived long enough is healthy; it resets the failure count. */
export function connectionHealthy(gotBytes: boolean, livedMs: number): boolean {
  return gotBytes || livedMs >= HEALTHY_MS;
}
