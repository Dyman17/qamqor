// The pen of an animal is written in its row only when it differs from the pen most of the herd is in (design v5, system.md section 8):
// a row that repeats the same pen forty times says nothing. An animal with no pen is "different" when the others have one.
export interface HasPen {
  penId: string | null;
}

/** The pen id most animals share (null = most are in no pen); undefined for an empty herd. A tie goes to the pen met first. */
export function majorityPen(animals: readonly HasPen[]): string | null | undefined {
  if (animals.length === 0) return undefined;
  const count = new Map<string | null, number>();
  for (const a of animals) count.set(a.penId, (count.get(a.penId) ?? 0) + 1);
  let best: string | null | undefined;
  let max = 0;
  for (const [id, n] of count) {
    if (n > max) {
      best = id;
      max = n;
    }
  }
  return best;
}

/** Show the pen in the row of this animal? Never in a herd of one (nothing to compare with). */
export const showPen = (animal: HasPen, herd: readonly HasPen[], majority: string | null | undefined = majorityPen(herd)): boolean =>
  herd.length > 1 && animal.penId !== majority;

const SEVERITY: Record<string, number> = { danger: 0, warning: 1 };
/** rows with a problem first (outside the zone, attention), then no connection and unknown, then the rest; by name inside a group */
export const severity = (status: string): number => SEVERITY[status] ?? (status === 'ok' ? 3 : 2);

export function sortHerd<T extends { status: string; name: string }>(animals: readonly T[]): T[] {
  return [...animals].sort((a, b) => severity(a.status) - severity(b.status) || a.name.localeCompare(b.name));
}

/** What the herd list really shows: the search (name or tag), then the status chip, then the severity order. The screen renders exactly this. */
export function visibleHerd<T extends { status: string; name: string; tag: string }>(
  all: readonly T[],
  search: string,
  filter: 'all' | string,
): { searchMatches: T[]; shown: T[] } {
  const q = search.trim().toLowerCase();
  const searchMatches = q ? all.filter((a) => a.name.toLowerCase().includes(q) || a.tag.toLowerCase().includes(q)) : [...all];
  return { searchMatches, shown: sortHerd(filter === 'all' ? searchMatches : searchMatches.filter((a) => a.status === filter)) };
}

/**
 * The third line of a row, one of: 'out' (tag and the distance from the pen), 'pen' (tag and the pen's name), 'tag' (the tag alone). An animal that is out of its zone
 * already says so in the status word above: its line never repeats it as "Не в загоне" (no pen), it gives the distance when it is known, else only the tag.
 */
export function rowSubKind(a: { status: string; penId: string | null }, penShown: boolean, hasDistance: boolean): 'out' | 'pen' | 'tag' {
  if (a.status === 'danger' && hasDistance) return 'out';
  if (penShown && !(a.status === 'danger' && !a.penId)) return 'pen';
  return 'tag';
}
