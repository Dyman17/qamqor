import React from 'react';
import { View, Text, TouchableOpacity } from 'react-native';
import { useTheme } from '../theme/scale';
import { useI18n } from './provider.tsx';
import { LANG_NAME } from './languages';
import { OFFERED_LANGS } from './flags';

/** "Қазақша / Русский": two real buttons, each named in its own language; the choice applies at once. */
export const LanguageSwitch: React.FC = () => {
  const { colors, spacing, typography, radius, sizes } = useTheme();
  const { lang, setLang, t } = useI18n();
  // one language on offer: nothing to choose
  if (OFFERED_LANGS.length < 2) return null;
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={t('lang.label')} style={{ flexDirection: 'row', gap: spacing.sm }}>
      {OFFERED_LANGS.map((l) => {
        const active = l === lang;
        return (
          <TouchableOpacity
            key={l}
            onPress={() => setLang(l)}
            accessibilityRole="radio"
            accessibilityState={{ checked: active, selected: active }}
            accessibilityLabel={LANG_NAME[l]}
            style={{
              flex: 1,
              minHeight: Math.max(48, sizes.touch),
              justifyContent: 'center',
              alignItems: 'center',
              borderRadius: radius.pill,
              borderWidth: 1,
              borderColor: active ? colors.primary : colors.borderSubtle,
              backgroundColor: active ? colors.primary : colors.surface1,
              paddingHorizontal: spacing.md,
            }}
          >
            <Text style={[typography.body, { color: active ? colors.onPrimary : colors.ink, fontWeight: active ? '700' : '400', textAlign: 'center' }]}>{LANG_NAME[l]}</Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
};
