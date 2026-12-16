import React from 'react';
import { Text, View } from 'react-native';
import { Touch } from '../ui/Touch';
import { useTheme } from '../theme/scale';
import { useI18n } from './provider.tsx';
import { LANG_NAME, isLang } from './languages';
import { OFFERED_LANGS } from './flags';

/** "Қазақша · Русский": two text buttons in one line (the login header, audit 13): each name in its own language, the chosen one 500 and ink, the
 *  other 400; each target 48 dp high. A radio group for a screen reader. The choice applies at once. */
export const LanguageLinks: React.FC = () => {
  const { lang, setLang, t } = useI18n();
  const { colors, typography, radius } = useTheme();
  if (OFFERED_LANGS.length < 2) return null;
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={t('lang.label')} style={{ flexDirection: 'row', alignItems: 'center' }}>
      {OFFERED_LANGS.map((l, i) => {
        const on = l === lang;
        return (
          <React.Fragment key={l}>
            {i > 0 ? <Text importantForAccessibility="no" style={[typography.body, { color: colors.ink2 }]}>·</Text> : null}
            <Touch
              radius={radius.btnSm}
              onPress={() => { if (isLang(l)) setLang(l); }}
              accessibilityRole="radio"
              accessibilityLabel={LANG_NAME[l]}
              accessibilityState={{ checked: on, selected: on }}
              style={{ minHeight: 48, minWidth: 48, justifyContent: 'center', paddingHorizontal: 8 }}
            >
              <Text style={[typography.body, { fontWeight: on ? '500' : '400', color: on ? colors.ink : colors.ink2, paddingVertical: 2, borderBottomWidth: 2, borderBottomColor: on ? colors.primary : 'transparent' }]}>{LANG_NAME[l]}</Text>
            </Touch>
          </React.Fragment>
        );
      })}
    </View>
  );
};
