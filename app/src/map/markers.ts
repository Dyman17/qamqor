// What the map draws for an animal, pure (design v5, system.md section 5). Shared by the drawn scheme and the tests.

/** marker size in dp by status: the animal outside the pen is the largest */
export function markerSize(status: string): number {
  return status === 'danger' ? 40 : status === 'warning' ? 30 : 24;
}

/** a name is drawn only for an animal in trouble and for the selected one; with 50 animals the map would be unreadable otherwise */
export const hasPlaque = (status: string, selected: boolean): boolean => selected || status === 'danger';

/** drawing order: the quiet ones first, attention above them, the animal outside the pen LAST (on top); the input order is kept inside a group */
export function markerOrder<T extends { status: string }>(items: readonly T[]): T[] {
  const rank = (s: string) => (s === 'danger' ? 3 : s === 'warning' ? 2 : s === 'ok' ? 0 : 1);
  return items.map((it, i) => ({ it, i })).sort((a, b) => rank(a.it.status) - rank(b.it.status) || a.i - b.i).map((x) => x.it);
}

interface Bounds {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}
/** the bounds zoomed in by `level` steps (each halves the span) around the anchor, or around their own middle; level 0 is the input */
export function zoomedBounds(b: Bounds, level: number, anchor: { lat: number; lng: number } | null): Bounds {
  if (level <= 0) return b;
  const f = 2 ** -level;
  const cLat = anchor ? anchor.lat : (b.minLat + b.maxLat) / 2;
  const cLng = anchor ? anchor.lng : (b.minLng + b.maxLng) / 2;
  const hLat = ((b.maxLat - b.minLat) / 2) * f;
  const hLng = ((b.maxLng - b.minLng) / 2) * f;
  return { minLat: cLat - hLat, maxLat: cLat + hLat, minLng: cLng - hLng, maxLng: cLng + hLng };
}
