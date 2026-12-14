// Build-time switch for the Kazakh draft. The kk strings have not been checked by a native speaker (docs/frontend/qa/kk-app-pending.md),
// so a published build must not offer or select them. EXPO_PUBLIC_KK_DRAFT=true|false decides; without it, development builds only.
import type { Lang } from './types';

export function kkDraftFromEnv(value: string | undefined, isDev: boolean): boolean {
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  if (value === undefined) return isDev;
  return false;
}

declare const __DEV__: boolean | undefined;

/** Read once; `process.env.EXPO_PUBLIC_*` is inlined by the bundler. */
export const KK_DRAFT: boolean = kkDraftFromEnv(process.env.EXPO_PUBLIC_KK_DRAFT, typeof __DEV__ !== 'undefined' && __DEV__ === true);

const ALL: readonly Lang[] = ['kk', 'ru'];
/** Languages the picker offers, in display order. */
export const offeredLangs = (kkEnabled: boolean): readonly Lang[] => ALL.filter((l) => kkEnabled || l !== 'kk');
export const OFFERED_LANGS: readonly Lang[] = offeredLangs(KK_DRAFT);
