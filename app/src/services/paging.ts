// Pure paging helpers (no imports, so node --test can run them): follow the server's X-Next-Cursor header to the end.

/** server max page size (server/src/common/pagination.ts PAGE_MAX_LIMIT) */
export const PAGE_LIMIT = 100;
/** a guard against a cursor that never ends, not a normal limit: 50 pages = 5000 rows */
export const MAX_PAGES = 50;

export interface PageResult<T> {
  data: T[];
  next: string | null;
}

export interface AllPages<T> {
  items: T[];
  /** true when the loop stopped on the page cap or a repeated cursor: the list is incomplete */
  truncated: boolean;
}

export function pagePath(base: string, cursor: string | null, limit = PAGE_LIMIT): string {
  return `${base}?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
}

/** Loads every page. Deduplicates by id (a later page wins), stops on a repeated cursor or after `maxPages`. */
export async function loadAllPages<T extends { id: string }>(
  fetchPage: (cursor: string | null) => Promise<PageResult<T>>,
  maxPages = MAX_PAGES,
): Promise<AllPages<T>> {
  const byId = new Map<string, T>();
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let i = 0; i < maxPages; i++) {
    const r = await fetchPage(cursor);
    for (const x of r.data) byId.set(x.id, x);
    if (!r.next) return { items: [...byId.values()], truncated: false };
    if (seen.has(r.next)) break;
    seen.add(r.next);
    cursor = r.next;
  }
  return { items: [...byId.values()], truncated: true };
}
