// Pure decision for the herd headline (site Overview, map and herd notes; app banner). No imports on purpose: tested with `node --test`.
// The body is the same as app/src/services/positionsHeadline.ts (only this header differs): change both together. A safety product must not say
// "all in place" unless every animal with a collar has FRESH data inside its pen.

export interface HeadlineAnimal {
  status: 'ok' | 'danger' | 'warning' | 'offline';
  collarId: string | null;
  penId: string | null;
  lastSeenAt: string | null;
  /** last interval issued to the collar, seconds; null/absent = unknown (the default freshness applies) */
  expectedIntervalSec?: number | null;
}
export interface HeadlineGateway {
  name: string;
  status?: 'ACTIVE' | 'REVOKED';
  linkStatus?: 'ONLINE' | 'OFFLINE' | 'NEVER_SEEN';
  lastHeartbeatAt?: string | null;
}
export interface HeadlineAlert { type: string; severity: string; status: string; createdAt: string }

/** Data older than this is "outdated" (2 x the normal LoRa interval of 300 s; the server calls a collar offline after 15 min). A collar that was told to report
 * less often is allowed 2 x ITS interval instead: see freshMsOf. */
export const FRESH_MS = 10 * 60 * 1000;

/** Per-animal freshness window: max(default, 2 x the interval last issued to this collar). */
export function freshMsOf(a: { expectedIntervalSec?: number | null }, freshMs: number = FRESH_MS): number {
  const i = a.expectedIntervalSec;
  return typeof i === 'number' && Number.isFinite(i) && i > 0 ? Math.max(freshMs, 2 * i * 1000) : freshMs;
}

export type HeadlineKind = 'unknown' | 'issues' | 'allInPlace' | 'partial' | 'noCollars' | 'noAnimals';
export type HeadlineReason = 'gateway' | 'stale' | 'critical';
export interface Headline {
  kind: HeadlineKind;
  /** why positions cannot be trusted (kind === 'unknown') */
  reasons: HeadlineReason[];
  /** ISO time since which the data is missing: the oldest of the causes; null when unknown or never */
  since: string | null;
  gatewayName: string | null;
  /** ISO time of the oldest last heartbeat among the offline bases (null: none offline or never heard) */
  gatewaySince: string | null;
  counts: { total: number; withCollar: number; confirmed: number; stale: number; noCollar: number; noPen: number; danger: number; warning: number; offline: number; criticalOpen: number };
}

const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const n = Date.parse(iso);
  return Number.isFinite(n) ? n : null;
};

export function computeHeadline(
  animals: readonly HeadlineAnimal[],
  gateways: readonly HeadlineGateway[] | null,
  alerts: readonly HeadlineAlert[],
  now: number,
  freshMs: number = FRESH_MS,
): Headline {
  const c = { total: animals.length, withCollar: 0, confirmed: 0, stale: 0, noCollar: 0, noPen: 0, danger: 0, warning: 0, offline: 0, criticalOpen: 0 };
  const sinceCandidates: number[] = [];
  for (const a of animals) {
    if (!a.collarId) { c.noCollar++; continue; }
    c.withCollar++;
    const seen = ms(a.lastSeenAt);
    const fresh = seen !== null && now - seen <= freshMsOf(a, freshMs);
    if (!fresh) { c.stale++; if (seen !== null) sinceCandidates.push(seen); }
    if (a.status === 'danger') c.danger++;
    else if (a.status === 'warning') c.warning++;
    else if (a.status === 'offline') c.offline++;
    if (!a.penId) c.noPen++;
    if (fresh && a.status === 'ok' && a.penId) c.confirmed++;
  }

  const down = (gateways ?? []).filter((g) => g.status !== 'REVOKED' && g.linkStatus === 'OFFLINE');
  let gatewayName: string | null = null;
  for (const g of down) {
    const hb = ms(g.lastHeartbeatAt);
    if (hb !== null) sinceCandidates.push(hb);
  }
  if (down.length) gatewayName = down.length === 1 ? down[0].name : null;
  const hbs = down.map((g) => ms(g.lastHeartbeatAt)).filter((n): n is number => n !== null);
  const gatewaySince = hbs.length ? new Date(Math.min(...hbs)).toISOString() : null;

  const open = alerts.filter((a) => a.status === 'ACTIVE' && a.severity === 'CRITICAL');
  c.criticalOpen = open.length;
  // a CRITICAL breach says where the animal IS, so it is an "issue", not a loss of data; any other critical alert (e.g. base offline) is
  const unknownCritical = open.filter((a) => a.type !== 'GEOFENCE_BREACH');
  for (const a of unknownCritical) { const t = ms(a.createdAt); if (t !== null) sinceCandidates.push(t); }

  const reasons: HeadlineReason[] = [];
  if (down.length) reasons.push('gateway');
  if (c.stale > 0) reasons.push('stale');
  if (unknownCritical.length) reasons.push('critical');

  const since = reasons.length && sinceCandidates.length ? new Date(Math.min(...sinceCandidates)).toISOString() : null;
  const base = { reasons, since, gatewayName, gatewaySince: reasons.includes('gateway') ? gatewaySince : null, counts: c };

  if (reasons.length) return { kind: 'unknown', ...base };
  if (c.danger + c.warning + c.offline + c.criticalOpen > 0) return { kind: 'issues', ...base, since: null };
  if (c.total === 0) return { kind: 'noAnimals', ...base, since: null };
  if (c.withCollar === 0) return { kind: 'noCollars', ...base, since: null };
  if (c.confirmed === c.withCollar && c.noCollar === 0) return { kind: 'allInPlace', ...base, since: null };
  return { kind: 'partial', ...base, since: null };
}
