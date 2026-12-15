// What a tap on the notification carries and what the app does with it (next.md 4.3). Pure. The notification holds only opaque ids.

export interface OpenTarget {
  alertId: string;
  farmId: string;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** the `data` of a notification: only a breach with two well-formed ids is accepted */
export function parseOpenTarget(data: unknown): OpenTarget | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (d.type !== undefined && d.type !== 'GEOFENCE_BREACH') return null;
  const { alertId, farmId } = d;
  return typeof alertId === 'string' && typeof farmId === 'string' && ID.test(alertId) && ID.test(farmId) ? { alertId, farmId } : null;
}

export type OpenDecision =
  /** nobody is signed in: keep the target, show the login with a neutral line */
  | { kind: 'login' }
  /** the same farm: open the alert */
  | { kind: 'open' }
  /** another farm of this account: ask, never switch silently */
  | { kind: 'ask'; farmName: string; currentName: string }
  /** a farm this account has no access to: the same screen as a missing alert, without the other farm's name */
  | { kind: 'notFound' };

export function decideOpen(target: OpenTarget, s: { signedIn: boolean; farmId: string | null; memberships: ReadonlyArray<{ farmId: string; farmName: string }> }): OpenDecision {
  if (!s.signedIn) return { kind: 'login' };
  if (target.farmId === s.farmId) return { kind: 'open' };
  const other = s.memberships.find((m) => m.farmId === target.farmId);
  if (!other) return { kind: 'notFound' };
  const current = s.memberships.find((m) => m.farmId === s.farmId);
  return { kind: 'ask', farmName: other.farmName, currentName: current?.farmName ?? '' };
}

/**
 * qamqor://alert/<alertId>?farm=<farmId>: opens an alert through the same flow as a tap on the notification (used to test it without FCM,
 * and by nothing else). Only this shape, only plain ids; it opens a screen the person could open from the journal, it changes nothing.
 */
export function parseAlertLink(url: unknown): OpenTarget | null {
  if (typeof url !== 'string') return null;
  const m = /^qamqor:\/\/alert\/([A-Za-z0-9_-]{1,64})\?(?:.*&)?farm=([A-Za-z0-9_-]{1,64})(?:&.*)?$/.exec(url);
  return m ? { alertId: m[1], farmId: m[2] } : null;
}
