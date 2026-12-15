// The local draft of a fence (next.md 1.6). Pure: the storage is a port, node --test runs this code.
// The draft is written after every step, separately for every pen (and one for a new pen), per account and farm. It remembers what the
// server had when the work began (`base`): the editToken and the shape, so "the server changed meanwhile" can be told later, and the
// operationId of a save that was started (a repeat after a lost answer carries the same id, so no second pen appears).
import { snapPoint, type Pt } from './geometry.ts';

export interface DraftBase {
  /** the pen's editToken when the work began; null for a new pen */
  editToken: string | null;
  /** the pen's open ring when the work began; null for a new pen */
  ring: Pt[] | null;
}

export interface Draft {
  v: 1;
  /** null = a new pen */
  penId: string | null;
  name: string;
  points: Pt[];
  base: DraftBase;
  /** the id of a save that was sent and may or may not have arrived; null = none started */
  operationId: string | null;
  savedAt: number;
}

export interface KV {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export const draftKey = (userId: string, farmId: string, penId: string | null): string => `qamqor.fence.draft.v1.${userId}.${farmId}.${penId ?? 'new'}`;

const isPt = (p: unknown): p is Pt => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0] as number) <= 180 && Math.abs(p[1] as number) <= 90;
const isRing = (r: unknown): r is Pt[] => Array.isArray(r) && r.length <= 500 && r.every(isPt);

/** a stored string -> a draft, or null when it is not one (a damaged record is dropped, never half-used) */
export function parseDraft(raw: string | null): Draft | null {
  if (!raw) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const b = o.base as Record<string, unknown> | undefined;
  if (o.v !== 1 || !(o.penId === null || typeof o.penId === 'string') || typeof o.name !== 'string' || !isRing(o.points) || !b || typeof b !== 'object') return null;
  if (!(b.editToken === null || typeof b.editToken === 'string') || !(b.ring === null || isRing(b.ring))) return null;
  if (!(o.operationId === null || typeof o.operationId === 'string') || typeof o.savedAt !== 'number' || !Number.isFinite(o.savedAt)) return null;
  return { v: 1, penId: o.penId as string | null, name: o.name, points: (o.points as Pt[]).map(snapPoint), base: { editToken: b.editToken as string | null, ring: b.ring ? (b.ring as Pt[]).map(snapPoint) : null }, operationId: o.operationId as string | null, savedAt: o.savedAt };
}

/** a draft that holds nothing worth keeping: no points and no typed name, no save in flight */
export const isEmptyDraft = (d: Draft): boolean => d.points.length === 0 && d.name.trim() === '' && d.operationId === null;

/** same = the server still has what the work began from; stale = the pen changed meanwhile; new = a draft of a new pen (nothing to compare) */
export function draftStatus(d: Draft, serverEditToken: string | null | undefined): 'same' | 'stale' | 'new' {
  if (d.penId === null) return 'new';
  return serverEditToken !== undefined && serverEditToken !== null && d.base.editToken === serverEditToken ? 'same' : 'stale';
}

export interface DraftStore {
  load(penId: string | null): Promise<Draft | null>;
  /** an empty draft is removed instead of written */
  save(d: Draft): Promise<boolean>;
  clear(penId: string | null): Promise<void>;
}

/** failures of the storage never throw: load gives null, save gives false (the editor then says the draft could not be kept) */
export function createDraftStore(kv: KV, userId: string, farmId: string): DraftStore {
  return {
    async load(penId) {
      try {
        return parseDraft(await kv.get(draftKey(userId, farmId, penId)));
      } catch {
        return null;
      }
    },
    async save(d) {
      try {
        if (isEmptyDraft(d)) await kv.remove(draftKey(userId, farmId, d.penId));
        else await kv.set(draftKey(userId, farmId, d.penId), JSON.stringify(d));
        return true;
      } catch {
        return false;
      }
    },
    async clear(penId) {
      try {
        await kv.remove(draftKey(userId, farmId, penId));
      } catch {
        /* nothing to do */
      }
    },
  };
}
