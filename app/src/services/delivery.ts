// Delivery of a pen border to the collars (design v5, next.md section 2): "saved on the server" is not "the collar has it".
// Pure: node --test runs exactly this code. ONE table for every place (pen list, pen, collar, profile, map sheet).
// The rule that matters most: green (`tone: 'ok'`) exists ONLY for a SYNCED that carries both stage-7c fields. A server that
// does not send them (the one deployed earlier) gets an honest "no data", never a claim.
import type { Collar, ConnState, GeofenceSync } from '../types';

export type DeliveryKey =
  | 'synced'
  | 'pending'
  | 'pendingPlain'
  | 'changed'
  | 'offline'
  | 'notbuildable'
  | 'expired'
  | 'rejcrc'
  | 'rejgeo'
  | 'rejver'
  | 'rejother'
  | 'serveronly'
  | 'notprepared'
  | 'nofence'
  | 'removal'
  | 'removed'
  | 'nodata';

/** colour family; `ok` is the only green */
export type Tone = 'ok' | 'wait' | 'danger' | 'warning' | 'quiet' | 'unknown';

export interface DeliveryInfo {
  key: DeliveryKey;
  tone: Tone;
  /** the time the text names: when the collar confirmed (synced), when it refused (rej*), when the grant ended (expired), since when it is silent (offline) */
  at: string | null;
  /** synced only: the end of the grant, when less than a day is left */
  until: string | null;
}

const DAY_MS = 24 * 3600 * 1000;
const TONES: Record<DeliveryKey, Tone> = {
  synced: 'ok',
  pending: 'wait',
  pendingPlain: 'wait',
  changed: 'wait',
  offline: 'wait',
  notbuildable: 'danger',
  expired: 'warning',
  rejcrc: 'danger',
  rejgeo: 'danger',
  rejver: 'danger',
  rejother: 'danger',
  serveronly: 'quiet',
  notprepared: 'quiet',
  nofence: 'quiet',
  removal: 'warning',
  removed: 'quiet',
  nodata: 'unknown',
};
export const isRejection = (k: DeliveryKey): boolean => k === 'rejcrc' || k === 'rejgeo' || k === 'rejver' || k === 'rejother';

const time = (iso: unknown): number => (typeof iso === 'string' ? Date.parse(iso) : Number.NaN);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** The delivery state of one collar. `conn` and `lastSeenAt` are the collar's own (only the OFFLINE wording needs them). */
export function deliveryOf(sync: GeofenceSync | null | undefined, conn: ConnState | undefined, lastSeenAt: string | null | undefined, now: number): DeliveryInfo {
  const out = (key: DeliveryKey, at: string | null = null, until: string | null = null): DeliveryInfo => ({ key, tone: TONES[key], at, until });
  if (!sync || typeof sync !== 'object') return out('nodata');
  const rej = sync.rejection;
  if (rej && typeof rej === 'object') {
    const k: DeliveryKey = rej.reason === 'CRC' || rej.reason === 'LENGTH' ? 'rejcrc' : rej.reason === 'GEOMETRY' ? 'rejgeo' : rej.reason === 'VERSION' ? 'rejver' : 'rejother';
    return out(k, str(rej.at));
  }
  switch (sync.state) {
    case 'NO_FENCE':
      return out(sync.removal === 'PENDING' ? 'removal' : sync.removal === 'CONFIRMED' ? 'removed' : 'nofence');
    case 'NOT_PREPARED':
      return out(sync.serverOnly === true ? 'serveronly' : 'notprepared');
    case 'PENDING': {
      const r = sync.pendingReason;
      if (r === 'NOT_BUILDABLE') return out('notbuildable');
      if (r === 'EXPIRED') return out('expired', str(sync.validUntil));
      if (conn === 'OFFLINE') return out('offline', str(lastSeenAt));
      if (r === 'NEW_VERSION') return out('pending');
      if (r === 'CONFIG_CHANGED') return out('changed');
      return out('pendingPlain'); // an older server: it waits, and nothing more is known
    }
    case 'SYNCED': {
      // both fields are ALWAYS present on a server that knows the new meaning of SYNCED; without them it is only "the numbers match"
      if (!('pendingReason' in sync) || !('validUntil' in sync)) return out('nodata');
      if (sync.pendingReason) return out('pendingPlain');
      const end = time(sync.validUntil);
      if (Number.isFinite(end) && end <= now) return out('expired', str(sync.validUntil));
      const soon = Number.isFinite(end) && end - now < DAY_MS ? str(sync.validUntil) : null;
      return out('synced', str(sync.appliedAt), soon);
    }
    default:
      return out('nodata');
  }
}

// ---- a pen: "N of M" ------------------------------------------------------------------------------------------------------------

export interface PenAnimal {
  id: string;
  name: string;
  collarId: string | null;
}

export interface DeliveryRow {
  animalId: string;
  animalName: string;
  deviceId: string;
  code: string | null;
  info: DeliveryInfo;
  lastSeenAt: string | null;
  conn: ConnState | null;
}

export type PenKind =
  /** the collar list is not loaded (yet): nothing is claimed */
  | 'unavailable'
  /** no animals */
  | 'none'
  /** only collars that the server alone watches */
  | 'server'
  | 'ok'
  | 'wait'
  | 'bad'
  /** some collar has no usable answer (an older server): a number is never invented for it */
  | 'unknown';

export interface PenDelivery {
  kind: PenKind;
  /** M: collars of the pen's animals, without the server-only ones */
  total: number;
  /** N: confirmed by the collar itself */
  confirmed: number;
  confirmedRows: DeliveryRow[];
  /** not confirmed and not unknown (they wait, or the collar refused) */
  waiting: DeliveryRow[];
  unknown: DeliveryRow[];
  /** refusals by the collar (rej*) among `waiting` */
  rejected: number;
  /** `notbuildable` among `waiting` */
  notBuildable: number;
  noCollar: number;
  serverOnly: number;
}

/** The delivery of one pen: its animals' collars, each judged by `deliveryOf`. `collars` null = not loaded. */
export function penDelivery(animals: readonly PenAnimal[], collars: readonly Collar[] | null, now: number): PenDelivery {
  const empty: PenDelivery = { kind: 'none', total: 0, confirmed: 0, confirmedRows: [], waiting: [], unknown: [], rejected: 0, notBuildable: 0, noCollar: 0, serverOnly: 0 };
  if (animals.length === 0) return empty;
  if (!collars) return { ...empty, kind: 'unavailable' };
  const byId = new Map(collars.map((c) => [c.deviceId, c]));
  const r = { ...empty, confirmedRows: [] as DeliveryRow[], waiting: [] as DeliveryRow[], unknown: [] as DeliveryRow[] };
  for (const a of animals) {
    if (!a.collarId) {
      r.noCollar++;
      continue;
    }
    const c = byId.get(a.collarId);
    const info = c ? deliveryOf(c.geofenceSync, c.status, c.lastSeenAt, now) : deliveryOf(undefined, undefined, null, now);
    if (info.key === 'serveronly') {
      r.serverOnly++;
      continue;
    }
    const row: DeliveryRow = { animalId: a.id, animalName: a.name, deviceId: a.collarId, code: c?.code ?? null, info, lastSeenAt: c?.lastSeenAt ?? null, conn: c?.status ?? null };
    r.total++;
    if (info.key === 'synced') {
      r.confirmed++;
      r.confirmedRows.push(row);
    } else if (info.key === 'nodata') r.unknown.push(row);
    else {
      r.waiting.push(row);
      if (isRejection(info.key)) r.rejected++;
      if (info.key === 'notbuildable') r.notBuildable++;
    }
  }
  if (r.total === 0) r.kind = r.serverOnly > 0 ? 'server' : 'none';
  else if (r.rejected > 0 || r.notBuildable > 0) r.kind = 'bad';
  else if (r.waiting.length > 0) r.kind = 'wait';
  else if (r.unknown.length > 0) r.kind = 'unknown';
  else r.kind = 'ok';
  return r;
}

/** the number "not in every collar" for the map sheet: collars that wait or refused. Unknown is NOT counted: it is not a known deviation. */
export const deviatingCollars = (pens: readonly PenDelivery[]): number => pens.reduce((n, p) => n + p.waiting.length, 0);
