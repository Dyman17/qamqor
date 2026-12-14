import type { Lang } from './types';

/** Language names are always written in their own language and are never translated. */
export const LANG_NAME: Record<Lang, string> = { kk: 'Қазақша', ru: 'Русский' };
/** Display order of the switch: "Қазақша / Русский". */
export const LANGS: readonly Lang[] = ['kk', 'ru'];
export const isLang = (v: unknown): v is Lang => v === 'kk' || v === 'ru';
