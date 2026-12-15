// Saving a fence (next.md 1.7, 1.8): the request bodies, what an answer or a failure means, and the conflict decision. Pure.
import { openFromClosed, snapPoint, toPolygon, type Pt } from './geometry.ts';

/** an RFC 4122 version 4 id from any source of random numbers (Hermes has no crypto.randomUUID); the id only has to be unique, not secret */
export function newOperationId(rand: () => number = Math.random): string {
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(rand() * 16).toString(16)).join('');
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${'89ab'[Math.floor(rand() * 4)]}${hex(3)}-${hex(12)}`;
}

export interface PenFromServer {
  id?: string;
  name?: string;
  polygon?: { coordinates?: unknown } | null;
  editToken?: string | null;
  animalIds?: string[];
}

/** the open ring of a pen's polygon snapped to the grid, or null when it is not a plain one-ring polygon */
export function openRingOf(polygon: PenFromServer['polygon']): Pt[] | null {
  const ring = (polygon?.coordinates as unknown[] | undefined)?.[0];
  if (!Array.isArray(ring)) return null;
  const open = openFromClosed(ring);
  return open ? open.map(snapPoint) : null;
}

/** equal shapes: the same points in the same order after snapping (a re-save of the same drawing, a renamed pen, a moved animal) */
export function sameShape(a: ReadonlyArray<Pt> | null, b: ReadonlyArray<Pt> | null): boolean {
  if (!a || !b || a.length !== b.length) return false;
  return a.every((p, i) => p[0] === b[i][0] && p[1] === b[i][1]);
}

export const createBody = (name: string, points: ReadonlyArray<Pt>, operationId: string) => ({ name: name.trim(), polygon: toPolygon(points), operationId });
/** PATCH with ONLY the polygon (and the version): the herd and the name of the pen are not touched */
export const patchBody = (points: ReadonlyArray<Pt>, editToken: string | null, operationId: string) => ({ polygon: toPolygon(points), ...(editToken ? { editToken } : {}), operationId });

export type SaveFailure =
  /** the request did not reach the server (no connection): nothing was saved, the draft stays */
  | { kind: 'network' }
  /** the request went out and no answer came (timeout, 502-504): whether it was saved is unknown; a repeat carries the same operationId */
  | { kind: 'noreply' }
  /** somebody changed the pen: the server's current state */
  | { kind: 'conflict'; current: PenFromServer | null }
  /** this operationId was used for something else: a new id and try again */
  | { kind: 'opReused' }
  /** the server refused the shape (400) */
  | { kind: 'invalid' }
  | { kind: 'forbidden' }
  /** the pen is gone */
  | { kind: 'gone' }
  | { kind: 'other' };

const isApi = (e: unknown): e is { status: number; code?: string; body?: unknown } => typeof e === 'object' && e !== null && typeof (e as { status?: unknown }).status === 'number';

export function classifySave(e: unknown): SaveFailure {
  if (!isApi(e)) return (e as { name?: string } | null)?.name === 'TimeoutError' || (e as { name?: string } | null)?.name === 'AbortError' ? { kind: 'noreply' } : { kind: 'network' };
  const body = (e.body && typeof e.body === 'object' ? e.body : {}) as { reason?: unknown; current?: unknown };
  if (e.status === 409) {
    if (body.reason === 'OPERATION_ID_REUSED') return { kind: 'opReused' };
    if (body.reason === 'EDIT_CONFLICT') return { kind: 'conflict', current: body.current && typeof body.current === 'object' ? (body.current as PenFromServer) : null };
    return { kind: 'other' };
  }
  if (e.status === 400 || e.code === 'VALIDATION') return { kind: 'invalid' };
  if (e.status === 403) return { kind: 'forbidden' };
  if (e.status === 404) return { kind: 'gone' };
  if (e.status === 502 || e.status === 503 || e.status === 504 || e.status === 408) return { kind: 'noreply' };
  return { kind: 'other' };
}

/**
 * What to do with an EDIT_CONFLICT. The editToken changes on ANY write (also when an animal is moved into the pen), so first the SHAPE is
 * compared with the one the work began from: the same shape = a silent repeat with the new token (only the polygon is sent, nothing of
 * the other writer is lost); another shape (or no `current` to compare) = the screen with both borders.
 */
export function conflictPlan(baseRing: ReadonlyArray<Pt> | null, current: PenFromServer | null): { action: 'retry'; editToken: string } | { action: 'screen' } {
  const cur = current ? openRingOf(current.polygon) : null;
  if (current && typeof current.editToken === 'string' && current.editToken && sameShape(baseRing, cur)) return { action: 'retry', editToken: current.editToken };
  return { action: 'screen' };
}

/** the coordinate the user typed: "43.90412", a comma as the decimal mark is accepted, spaces are ignored */
export type CoordCheck = { ok: true; value: number } | { ok: false; code: 'BAD_COORDINATE' | 'OUT_OF_RANGE' };
export function parseCoord(raw: string, axis: 'lat' | 'lng'): CoordCheck {
  const s = raw.trim().replace(/\s+/g, '').replace(',', '.');
  if (!/^[-+−]?(\d+(\.\d*)?|\.\d+)$/.test(s)) return { ok: false, code: 'BAD_COORDINATE' };
  const v = Number(s.replace('−', '-'));
  if (!Number.isFinite(v)) return { ok: false, code: 'BAD_COORDINATE' };
  return Math.abs(v) > (axis === 'lat' ? 90 : 180) ? { ok: false, code: 'OUT_OF_RANGE' } : { ok: true, value: v };
}
