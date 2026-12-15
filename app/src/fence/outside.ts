// Who ends up outside the new border (next.md 1.7 item 4). Counted on the device from the last positions: an animal that is inside the
// border the server has and outside the draft. A new pen has no animals yet, so nobody. Pure.
import { MIN_VERTICES, pointInRing, type Pt } from './geometry.ts';

export interface AnimalPos {
  id: string;
  name: string;
  lat: number | null;
  lng: number | null;
  lastSeenAt: string | null;
}

export function animalsOutside(draft: ReadonlyArray<Pt>, server: ReadonlyArray<Pt> | null, animals: readonly AnimalPos[]): AnimalPos[] {
  if (!server || server.length < MIN_VERTICES || draft.length < MIN_VERTICES) return [];
  return animals.filter((a) => {
    if (a.lat == null || a.lng == null || !Number.isFinite(a.lat) || !Number.isFinite(a.lng)) return false; // no position: nothing is claimed
    const p: Pt = [a.lng, a.lat];
    return pointInRing(p, server as Pt[]) && !pointInRing(p, draft as Pt[]);
  });
}
