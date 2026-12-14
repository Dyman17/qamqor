import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { loadLang, saveLang, detectLang } from './choice';
import { OFFERED_LANGS } from './flags';
import { createFmt, createT, txText, type Fmt } from './translate';
import type { Lang, TFn, Tx } from './types';

interface I18n {
  lang: Lang;
  /** applies at once (no remount, no session or screen state touched) and is saved for the next start */
  setLang: (l: Lang) => void;
  t: TFn;
  /** text of a message kept in state as a Tx */
  tx: (x: Tx) => string;
  fmt: Fmt;
  /** IANA zone of the open farm; dates are shown in it (device zone until a farm is loaded) */
  timeZone: string | null;
  setTimeZone: (tz: string | null) => void;
}

const Ctx = createContext<I18n | null>(null);

/** Sits above the session: the language is chosen before sign-in and survives sign-out and restarts. */
export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [lang, setLangState] = useState<Lang | null>(null);
  const [timeZone, setTimeZone] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    loadLang(AsyncStorage).then((l) => alive && setLangState((cur) => cur ?? l));
    return () => {
      alive = false;
    };
  }, []);

  const setLang = useCallback((l: Lang) => {
    if (!OFFERED_LANGS.includes(l)) return; // a gated-off language cannot be chosen
    setLangState(l);
    void saveLang(AsyncStorage, l);
  }, []);

  const active: Lang = lang && OFFERED_LANGS.includes(lang) ? lang : detectLang();
  useEffect(() => {
    // web only: the document language follows the app language (screen readers pick the voice from it)
    if (typeof document !== 'undefined') document.documentElement.lang = active;
  }, [active]);

  const value = useMemo<I18n>(() => {
    const t = createT(active);
    return { lang: active, setLang, t, tx: (x) => txText(t, x), fmt: createFmt(t, timeZone), timeZone, setTimeZone };
  }, [active, setLang, timeZone]);

  // hold the first frame until the saved choice is read, so the screen never flashes in the wrong language
  if (lang === null) return null;
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
};

export function useI18n(): I18n {
  const v = useContext(Ctx);
  if (!v) throw new Error('I18nProvider missing');
  return v;
}
