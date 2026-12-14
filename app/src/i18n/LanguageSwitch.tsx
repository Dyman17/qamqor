import React from 'react';
import { Segmented } from '../ui/Select';
import { useI18n } from './provider.tsx';
import { LANG_NAME, isLang } from './languages';
import { OFFERED_LANGS } from './flags';

/** "Қазақша / Русский": a segmented choice, each name written in its own language; the choice applies at once. */
export const LanguageSwitch: React.FC = () => {
  const { lang, setLang, t } = useI18n();
  // one language on offer: nothing to choose
  if (OFFERED_LANGS.length < 2) return null;
  return (
    <Segmented
      label={t('lang.label')}
      value={lang}
      options={OFFERED_LANGS.map((l) => ({ key: l, label: LANG_NAME[l] }))}
      onChange={(k) => {
        if (isLang(k)) setLang(k);
      }}
    />
  );
};
