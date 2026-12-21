import { fromProcessEnv, loraConfirmedCadenceSec, transportIntervals } from './intervals';

/**
 * Protection state of a collar (migration 0027): `protectionWeakSince` (start of the weak run, null = not weak) and `protectionStateAt`
 * (time of the newest LIVE sample that drove it). Both are cleared together whenever the collar leaves its animal / is deleted.
 */
export const PROTECTION_RESET = { protectionWeakSince: null, protectionStateAt: null } as const;

/** The state is "held" / "fresh" for at least this long, whatever the cadence ... */
export const PROTECTION_WINDOW_MIN_MS = 15 * 60_000;
/** ... and for 2 x the confirmed cadence + this margin (jitter, one lost packet) ... */
export const PROTECTION_WINDOW_MARGIN_MS = 60_000;
/** ... but never more than this: a state older than an hour is not "current" for anybody. */
export const PROTECTION_WINDOW_MAX_MS = 60 * 60_000;
/** Re-writing an UNCHANGED state only to refresh its time is skipped while the stored time is younger than this (and than window / 3). */
export const PROTECTION_REFRESH_MS = 5 * 60_000;

/**
 * One window for two questions: (a) two live "weak" reports belong to one run only if they are not further apart than this (a longer
 * silence did not "hold"); (b) the stored state is reported only while it is not older than this (otherwise the answer is "unknown").
 * The cadence is the confirmed one: LoRa = pollSecOverride or the LoRa default; any other link = the interval last issued.
 */
export function protectionWindowMs(d: { lastTransport?: string | null; pollSecOverride?: number | null; lastIssuedIntervalSec?: number | null } | null | undefined): number {
  let cadenceSec = 0;
  if (d?.lastTransport === 'LORA') cadenceSec = loraConfirmedCadenceSec(d, transportIntervals(fromProcessEnv));
  else if (typeof d?.lastIssuedIntervalSec === 'number' && d.lastIssuedIntervalSec > 0) cadenceSec = d.lastIssuedIntervalSec;
  return Math.min(PROTECTION_WINDOW_MAX_MS, Math.max(PROTECTION_WINDOW_MIN_MS, 2 * cadenceSec * 1000 + PROTECTION_WINDOW_MARGIN_MS));
}

/** What the collar DTO reports: true only while a weak report is fresh, false while a "not weak" one is fresh, otherwise null (unknown). */
export function protectionOf(d: any, nowMs: number = Date.now()): { protectionWeak: boolean | null; protectionWeakSince: string | null } {
  const at = d?.protectionStateAt ? new Date(d.protectionStateAt).getTime() : NaN;
  if (!Number.isFinite(at) || nowMs - at > protectionWindowMs(d)) return { protectionWeak: null, protectionWeakSince: null };
  const since = d.protectionWeakSince ? new Date(d.protectionWeakSince) : null;
  if (since && !Number.isNaN(since.getTime())) return { protectionWeak: true, protectionWeakSince: since.toISOString() };
  return { protectionWeak: false, protectionWeakSince: null };
}
