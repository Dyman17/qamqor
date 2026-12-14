// Which language the app starts in. Pure, so the first-run rule and the persistence are tested without React.
import { isLang } from './languages.ts';
import type { Lang } from './types';

export const LANG_STORAGE_KEY = 'qamqor.lang.v1';

export interface KeyValueStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

/** First run: the device locale (from Intl) says Kazakh -> kk, anything else, or no Intl -> ru. */
export function detectLang(intl: { DateTimeFormat?: new () => { resolvedOptions(): { locale: string } } } | undefined = typeof Intl === 'undefined' ? undefined : (Intl as never)): Lang {
  try {
    const locale = intl?.DateTimeFormat ? new intl.DateTimeFormat().resolvedOptions().locale : '';
    return /^kk(\b|-|_)/i.test(locale) ? 'kk' : 'ru';
  } catch {
    return 'ru';
  }
}

/** The saved choice if there is a valid one, else the device-based default. A failing store is not an error. */
export async function loadLang(store: KeyValueStore, detect: () => Lang = detectLang): Promise<Lang> {
  try {
    const raw = await store.getItem(LANG_STORAGE_KEY);
    if (isLang(raw)) return raw;
  } catch {
    /* storage unavailable */
  }
  return detect();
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
