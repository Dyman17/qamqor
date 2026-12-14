// Which language the app starts in. Pure, so the first-run rule and the persistence are tested without React.
import { isLang } from './languages.ts';
import { KK_DRAFT } from './flags.ts';
import type { Lang } from './types';

export const LANG_STORAGE_KEY = 'qamqor.lang.v1';

export interface KeyValueStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

/** First run: the device locale (from Intl) says Kazakh -> kk (only while the Kazakh draft is enabled), anything else, or no Intl -> ru. */
export function detectLang(intl: { DateTimeFormat?: new () => { resolvedOptions(): { locale: string } } } | undefined = typeof Intl === 'undefined' ? undefined : (Intl as never), kkEnabled: boolean = KK_DRAFT): Lang {
  try {
    const locale = intl?.DateTimeFormat ? new intl.DateTimeFormat().resolvedOptions().locale : '';
    return kkEnabled && /^kk(\b|-|_)/i.test(locale) ? 'kk' : 'ru';
  } catch {
    return 'ru';
  }
}

/** The saved choice if there is a valid one, else the device-based default. A failing store is not an error. */
export async function loadLang(store: KeyValueStore, detect: () => Lang = detectLang, kkEnabled: boolean = KK_DRAFT): Promise<Lang> {
  try {
    const raw = await store.getItem(LANG_STORAGE_KEY);
    // a saved kk falls back to ru while the Kazakh draft is gated off (the saved value is kept)
    if (isLang(raw)) return raw === 'kk' && !kkEnabled ? 'ru' : raw;
  } catch {
    /* storage unavailable */
  }
  const d = detect();
  return d === 'kk' && !kkEnabled ? 'ru' : d;
}

/** Returns false when the choice could not be saved (it still applies until the app is closed). */
export async function saveLang(store: KeyValueStore, lang: Lang): Promise<boolean> {
  try {
    await store.setItem(LANG_STORAGE_KEY, lang);
    return true;
  } catch {
    return false;
  }
}
