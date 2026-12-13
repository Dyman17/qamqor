import { t } from '../i18n';
import { request, type AnimalDto } from './api';
import { toast } from './common';

// server max page size is 100 (server/src/common/pagination.ts PAGE_MAX_LIMIT); the next page cursor comes in the X-Next-Cursor header
export const PAGE_LIMIT = 100;
export const MAX_PAGES = 50; // 5000 rows: a guard against a cursor that never ends, not a normal limit

export interface AllPages<T> { items: T[]; truncated: boolean }

/** Follows the cursor until it ends. Stops on a repeated cursor or after `maxPages` and then reports `truncated`. */
export async function loadAllPages<T extends { id: string }>(
  fetchPage: (cursor: string | null) => Promise<{ data: T[]; next: string | null }>,
  maxPages = MAX_PAGES,
): Promise<AllPages<T>> {
  const byId = new Map<string, T>();
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let i = 0; i < maxPages; i++) {
    const r = await fetchPage(cursor);
    for (const x of r.data) byId.set(x.id, x);
    if (!r.next) return { items: [...byId.values()], truncated: false };
    if (seen.has(r.next)) break; // the server repeats a cursor: stop instead of looping
    seen.add(r.next);
    cursor = r.next;
  }
  return { items: [...byId.values()], truncated: true };
}

/** The whole herd of the current farm (all pages). */
export function loadAllAnimals(signal?: AbortSignal): Promise<AllPages<AnimalDto>> {
  return loadAllPages<AnimalDto>((cursor) =>
    request<AnimalDto[]>('GET', `/animals?limit=${PAGE_LIMIT}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, undefined, { signal }));
}

/** loadAllAnimals for views that need the full list: a truncated result is announced, never silent. */
export async function loadHerd(signal?: AbortSignal): Promise<AnimalDto[]> {
  const r = await loadAllAnimals(signal);
  if (r.truncated) toast(t('a.paging.truncated', { n: r.items.length }));
  return r.items;
}
