import { loadAppConfig } from '../config/config';
import { deviceOfflineThresholdSec } from './intervals';

export type ConnState = 'ONLINE' | 'OFFLINE' | 'UNASSIGNED';

/** Collar is offline after this many missed pings (default 3 x NORMAL_PING_INTERVAL_SEC = 900 s). */
export function offlineThresholdMs(env: Record<string, string | undefined> = process.env): number {
  return loadAppConfig(env).offlineThresholdSec * 1000;
}

/**
 * Connectivity is derived from the time of the last ping, never stored.
 * A collar without an animal is UNASSIGNED; an assigned one that was never heard is OFFLINE.
 */
export function computeConnState(
  d: { hasAnimal: boolean; lastSeenAt: Date | null | undefined },
  now: number = Date.now(),
  thresholdMs: number = offlineThresholdMs(),
): ConnState {
  if (!d.hasAnimal) return 'UNASSIGNED';
  if (!d.lastSeenAt) return 'OFFLINE';
  return now - d.lastSeenAt.getTime() > thresholdMs ? 'OFFLINE' : 'ONLINE';
}

/** Per-collar threshold (ms): LoRa 3 x its confirmed cadence, others 3 x the interval last issued to it; never below the global one (see intervals.ts). */
export function deviceThresholdMs(
  d: { lastIssuedIntervalSec?: number | null; lastTransport?: string | null; pollSecOverride?: number | null } | null | undefined,
): number {
  return deviceOfflineThresholdSec(d) * 1000;
}
