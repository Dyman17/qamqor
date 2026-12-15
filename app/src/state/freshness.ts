// How fresh is the picture of the server on a screen (design v5, next.md section 5). Pure: node --test runs this code.
// Two questions are kept apart: (A) is what the SCREEN shows fresh (this module) and (B) is each collar's signal fresh (already in the rows).
// Nothing here ticks by the second: the words change once a minute at most, and "just now" is never claimed for what is older.
import type { Fmt } from '../i18n/translate.ts';
import type { TFn } from '../i18n/types';

/** a success younger than this is "just now" */
export const LIVE_MS = 60_000;
/** failures lasting this long are a lost connection */
export const LOST_MS = 120_000;

/** What a load remembers about itself (state/useLoad.ts fills it). Times are epoch ms of THIS device's clock. */
export interface LoadMeta {
  /** the last successful answer from the server; null = never in this scope */
  okAt: number | null;
  /** the first failure since that success; null = the last attempt succeeded */
  failedSince: number | null;
  /** the sync time of the device snapshot that is shown instead of a live answer; null = live data */
  snapshotAt: number | null;
  hasData: boolean;
}

export type Freshness = { kind: 'none' } | { kind: 'live' } | { kind: 'aging'; at: number } | { kind: 'lost'; at: number } | { kind: 'snapshot'; at: number };

export function freshnessOf(m: LoadMeta, now: number): Freshness {
  if (m.snapshotAt !== null) return { kind: 'snapshot', at: m.snapshotAt };
  if (!m.hasData || m.okAt === null) return { kind: 'none' };
  if (m.failedSince !== null) return now - m.failedSince >= LOST_MS ? { kind: 'lost', at: m.okAt } : { kind: 'aging', at: m.okAt };
  return now - m.okAt < LIVE_MS ? { kind: 'live' } : { kind: 'aging', at: m.okAt };
}

/** one verdict for a screen that reads several lists: the oldest success, the earliest failure, the oldest snapshot; a list without data = no claim */
export function combineMeta(ms: readonly LoadMeta[]): LoadMeta {
  const min = (xs: (number | null)[]): number | null => {
    const v = xs.filter((x): x is number => x !== null);
    return v.length ? Math.min(...v) : null;
  };
  const hasData = ms.length > 0 && ms.every((m) => m.hasData);
  return {
    okAt: hasData && ms.every((m) => m.okAt !== null || m.snapshotAt !== null) ? min(ms.map((m) => m.okAt)) : null,
    failedSince: min(ms.map((m) => m.failedSince)),
    snapshotAt: min(ms.map((m) => m.snapshotAt)),
    hasData,
  };
}

/** "1 мин назад" is true only while the picture is live: a frozen "1 min ago" would be a lie, so other states show the clock */
export const relativeTimeAllowed = (f: Freshness): boolean => f.kind === 'live' || f.kind === 'none';

/**
 * The words. 'line' = the quiet last line of the map sheet; 'strip' = the 40 dp strip under the title of a list or a detail.
 * null = nothing is written (the norm on a list has no noise; no data has the loading / error states).
 */
export function freshWords(f: Freshness, t: TFn, fmt: Fmt, where: 'line' | 'strip'): string | null {
  const when = (at: number) => fmt.stamp(new Date(at).toISOString());
  switch (f.kind) {
    case 'none':
      return null;
    case 'live':
      return where === 'line' ? t('fresh.live') : null;
    case 'aging':
    case 'snapshot':
      return t('fresh.at', { when: when(f.at) });
    case 'lost':
      return where === 'line' ? t('fresh.at', { when: when(f.at) }) : t('fresh.lostAt', { when: when(f.at) });
  }
}
