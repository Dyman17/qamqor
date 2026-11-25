export function getHerdEmptyState(
  herdCount: number,
  searchMatchCount: number,
  visibleCount: number,
) {
  if (visibleCount > 0) return null;
  if (herdCount === 0) return 'emptyHerd';
  if (searchMatchCount === 0) return 'noSearchMatches';
  return 'noStatusMatches';
}
