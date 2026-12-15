// The collar / base detail: what is shown and how it is keyed. Pure: node --test runs the code the screens use.
import type { Collar } from '../types';

/** the selection id of a device row: a collar and a base can never collide */
export const collarKey = (deviceId: string): string => `c:${deviceId}`;
export const gatewayKey = (id: string): string => `g:${id}`;
export function parseDeviceKey(k: string | null): { kind: 'collar' | 'gateway'; id: string } | null {
  if (!k) return null;
  if (k.startsWith('c:') && k.length > 2) return { kind: 'collar', id: k.slice(2) };
  if (k.startsWith('g:') && k.length > 2) return { kind: 'gateway', id: k.slice(2) };
  return null;
}

/** the selected device is gone only when the list it would be in was read successfully and does not hold it */
export function deviceGone(k: string | null, collars: readonly { deviceId: string }[] | null, gateways: readonly { id: string }[] | null): boolean {
  const p = parseDeviceKey(k);
  if (!p) return false;
  if (p.kind === 'collar') return collars !== null && !collars.some((c) => c.deviceId === p.id);
  return gateways !== null && !gateways.some((g) => g.id === p.id);
}

/** battery voltage in millivolts, only when the server sent a real number; never converted to a percentage, never guessed */
export function voltageMv(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : null;
}

/** the voltage of the last sample WITH the time it was taken (CollarDto.battery); null hides the row. The old `batteryMv` alone has no time, so it is not shown. */
export function batteryReading(b: unknown): { volts: number; measuredAt: string } | null {
  if (!b || typeof b !== 'object') return null;
  const { mv, measuredAt } = b as { mv?: unknown; measuredAt?: unknown };
  const v = voltageMv(mv);
  if (v == null || typeof measuredAt !== 'string' || !measuredAt || Number.isNaN(Date.parse(measuredAt))) return null;
  return { volts: v / 1000, measuredAt };
}

export type Confirmation = 'unknown' | 'noFence' | 'notPrepared' | 'pending' | 'synced' | 'removalPending' | 'rejected';
/** the collar's own confirmation of the fence; "synced" only when the server says the collar confirmed it (never from a saved request) */
export function confirmationOf(sync: Collar['geofenceSync']): Confirmation {
  if (!sync) return 'unknown';
  if (sync.rejection) return 'rejected';
  switch (sync.state) {
    case 'NO_FENCE': return sync.removal === 'PENDING' ? 'removalPending' : 'noFence';
    case 'NOT_PREPARED': return 'notPrepared';
    case 'PENDING': return 'pending';
    case 'SYNCED': return 'synced';
    default: return 'unknown';
  }
}

/** the code of a typed field: digits only, at most 8, kept as a string so a leading zero survives */
export const cleanCode = (v: string): string => v.replace(/[^0-9]/g, '').slice(0, 8);
