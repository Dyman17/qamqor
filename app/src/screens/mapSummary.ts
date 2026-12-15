import { positionConfidence } from '../map/confidence.ts';

// The map's summary (design v5, system.md section 5), pure: which animals the "outside the pen" row names and how the quiet line is joined.

/** the animals outside their pen, by name: the row "Вне зоны" lists them */
export function outAnimals<T extends { status: string; name: string }>(list: readonly T[]): T[] {
  return list.filter((a) => a.status === 'danger').sort((a, b) => a.name.localeCompare(b.name));
}

/** a pair "label: number" never breaks inside (no-break spaces) */
export const nb = (s: string): string => s.replace(/ /g, '\u00A0');

/** the quiet line under the problem row: each pair is unbreakable, the line breaks only at the dots between pairs */
export const summaryLine = (pairs: readonly string[]): string => pairs.map(nb).join(' · ');

/** the names in the problem row: all of them, or the first two and "+n" when there are many (never a wall of names) */
export function nameList(names: readonly string[], max = 2): { shown: string[]; more: number } {
  return { shown: names.slice(0, max), more: Math.max(0, names.length - max) };
}

export interface SummaryAnimal {
  status: string;
  name: string;
  penId: string | null;
  collarId: string | null;
  lastSeenAt: string | null;
}

/**
 * The numbers of the map summary, every one counted from the same list and named for what it counts:
 *  - `out`     animals the server says are outside their zone (status "danger"), the row "Вне зоны";
 *  - `noPen`   animals that have NO pen assigned ("Без загона"): a different thing, it may or may not overlap with `out`;
 *  - `offline` animals without connection: the server says so OR the collar has been silent beyond its window;
 *  - `online`  total minus offline, so "на связи N из M" and "нет связи K" always add up to M.
 */
export function summaryCounts(list: readonly SummaryAnimal[], now: number): { total: number; out: number; noPen: number; offline: number; online: number } {
  const offline = list.filter((a) => a.status === 'offline' || positionConfidence(a, now) === 'stale').length;
  return {
    total: list.length,
    out: outAnimals(list).length,
    noPen: list.filter((a) => !a.penId).length,
    offline,
    online: list.length - offline,
  };
}
