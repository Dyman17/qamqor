// The map provider's required credit as our own text chip (the native "i" button is blue and outside the palette). Tap opens the copyright page.
import React from 'react';
import { Linking, Text } from 'react-native';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { Touch } from '../ui/Touch';

export const AttributionChip: React.FC<{ left: number; bottom: number; maxWidth: number }> = ({ left, bottom, maxWidth }) => {
  const { colors, typography } = useTheme();
  const { t } = useI18n();
  const label = t('map.attribution');
  return (
    <Touch
      testID="map-attribution"
      accessibilityRole="link"
      accessibilityLabel={label}
      onPress={() => { Linking.openURL('https://www.openstreetmap.org/copyright').catch(() => {}); }}
      style={{ position: 'absolute', left, bottom, maxWidth, minHeight: 24, justifyContent: 'center', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8, backgroundColor: colors.surface0, borderWidth: 1, borderColor: colors.borderSubtle }}
    >
      <Text numberOfLines={2} style={[typography.caption, { color: colors.ink2 }]}>{label}</Text>
    </Touch>
  );
};
