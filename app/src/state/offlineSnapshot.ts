// What a snapshot may hold and how it comes back. Pure. A snapshot is DATA OF THE LAST SUCCESSFUL SYNC, never a live view:
// everything that says "how the animal / collar / base is doing right now" is replaced with "no current information" on the
// way back, and the values that keep their own timestamp (last seen at, last heartbeat) are kept as they were.
import type { Animal, DataMode, GeofencePen, Gateway } from '../types';

export type SnapshotKind = 'animals' | 'geofences' | 'gateways';
export const SNAPSHOT_KINDS: readonly SnapshotKind[] = ['animals', 'geofences', 'gateways'];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isId = (v: unknown): boolean => typeof v === 'string' && v.length > 0;

function allObjectsWithId(v: unknown): v is Array<Record<string, unknown>> {
  return Array.isArray(v) && v.every((x) => isObj(x) && isId(x.id));
}

/** a stored polygon must still be a closed-looking GeoJSON ring of finite [lng, lat] pairs, or the pen is not drawn from a snapshot */
function polygonOk(p: unknown): boolean {
  if (!isObj(p) || p.type !== 'Polygon' || !Array.isArray(p.coordinates) || !Array.isArray(p.coordinates[0])) return false;
  return (p.coordinates[0] as unknown[]).every((c) => Array.isArray(c) && c.length >= 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]));
}

/**
 * The value for the screens, or null when the stored shape is not what this version understands (then there is no snapshot).
 * Live state is degraded here:
 *  - animal: status 'offline', no pulse/heart-rate (they were values of that moment); position and lastSeenAt stay (they carry their time);
 *  - base: linkStatus 'OFFLINE' (never ONLINE from a snapshot), no queue depth, no heard collars.
 */
export function restoreKind(kind: SnapshotKind, data: unknown): unknown | null {
  if (kind === 'geofences') {
    if (!allObjectsWithId(data) || !data.every((p) => typeof p.name === 'string' && polygonOk(p.polygon))) return null;
    return data as unknown as GeofencePen[];
  }
  if (kind === 'animals') {
    if (!allObjectsWithId(data) || !data.every((a) => typeof a.name === 'string')) return null;
    return (data as unknown as Animal[]).map((a) => ({ ...a, status: 'offline' as const, pulseThreat: null, lastHeartRate: null, lastHeartRateAt: null }));
  }
  if (kind === 'gateways') {
    if (!allObjectsWithId(data) || !data.every((g) => typeof g.name === 'string')) return null;
    return (data as unknown as Gateway[]).map((g) => ({ ...g, linkStatus: 'OFFLINE' as const, queueDepth: null, collarsHeard: [], unknownHeard: [] }));
  }
  return null;
}

export interface Ident {
  userId: string | null;
  farmId: string | null;
  mode: DataMode | null;
}

/**
 * Where a finished load may be written, or null (do not write). `start` = the identity when the request began, `now` = when it
 * answered. The account and farm must be the same and present; the mode must be CONFIRMED now, and if it was already confirmed at
 * the start it must be the same one (a mode that changed under the request makes the answer's mode unknowable). An unknown mode
 * is never turned into REAL.
 */
export function writeTarget(start: Ident, now: Ident): { scope: { userId: string; farmId: string }; mode: DataMode } | null {
  if (!start.userId || !start.farmId || start.userId !== now.userId || start.farmId !== now.farmId) return null;
  if (!now.mode) return null;
  if (start.mode !== null && start.mode !== now.mode) return null;
  return { scope: { userId: now.userId as string, farmId: now.farmId as string }, mode: now.mode };
}
