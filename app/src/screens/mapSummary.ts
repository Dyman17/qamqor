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
