// Unknown is not zero. A count of a list that failed to load, or has not loaded yet, is a dash, never "0".
// After a failed refresh the last good count is kept but marked as outdated.
export type CountKind = 'known' | 'outdated' | 'loading' | 'unavailable';

export interface LoadLike {
  data: unknown | null;
  error: string | null;
  loading: boolean;
}

export function countKind(l: LoadLike): CountKind {
  if (l.data !== null && l.data !== undefined) return l.error ? 'outdated' : 'known';
  return l.loading && !l.error ? 'loading' : 'unavailable';
}

/** what is drawn in the number's place */
export const countText = (kind: CountKind, n: number): string => (kind === 'loading' || kind === 'unavailable' ? '—' : String(n));

/** the label key a screen reader / caption adds, or null when the number is plain */
export const countNote = (kind: CountKind): 'count.loading' | 'count.unavailable' | 'count.outdated' | null =>
  kind === 'loading' ? 'count.loading' : kind === 'unavailable' ? 'count.unavailable' : kind === 'outdated' ? 'count.outdated' : null;
