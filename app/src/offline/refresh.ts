// Saving the farm area a second time must UPDATE the saved area, not pile up an identical pack. Pure: node --test runs this code.
import type { Bounds } from './limits.ts';

export interface PackLike { id: string; bounds: Bounds; ready: boolean }
export type StartDecision = { kind: 'save' } | { kind: 'update'; replace: string[] };

const norm = (b: Bounds): Bounds => [Math.min(b[0], b[2]), Math.min(b[1], b[3]), Math.max(b[0], b[2]), Math.max(b[1], b[3])];

/** overlap / union of two boxes in degrees (0 .. 1) */
export function overlapShare(a: Bounds, b: Bounds): number {
  const [aw, as, ae, an] = norm(a), [bw, bs, be, bn] = norm(b);
  const w = Math.min(ae, be) - Math.max(aw, bw), h = Math.min(an, bn) - Math.max(as, bs);
  if (!(w > 0) || !(h > 0)) return 0;
  const inter = w * h;
  const union = (ae - aw) * (an - as) + (be - bw) * (bn - bs) - inter;
  return union > 0 ? inter / union : 0;
}

/** the farm area is "already saved" when a READY pack covers most of the same ground (the box moves a little as animals move):
 *  then the button says "update" and the old pack is replaced only after the new one is ready. A pack that is not ready never counts. */
export const SAME_AREA = 0.5;
export function decideStart(area: Bounds, packs: ReadonlyArray<PackLike>): StartDecision {
  const same = packs.filter((p) => p.ready && overlapShare(area, p.bounds) >= SAME_AREA).map((p) => p.id);
  return same.length ? { kind: 'update', replace: same } : { kind: 'save' };
}
