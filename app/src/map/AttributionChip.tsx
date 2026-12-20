// The map provider's required credit as our own text chip (the native "i" button is blue and outside the palette). Tap opens the copyright page.
import React, { useRef } from 'react';
import { Alert, Linking, Text } from 'react-native';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { Touch } from '../ui/Touch';
import { isStillTap, type Pt } from './tapGuard';

export const AttributionChip: React.FC<{ left: number; bottom: number; maxWidth: number; /** the real height of the chip (it grows with the system font): the fit keeps the herd above it */ onHeight?: (h: number) => void }> = ({ left, bottom, maxWidth, onHeight }) => {
  const { colors, typography } = useTheme();
  const { t } = useI18n();
  const label = t('map.attribution');
  // a swipe that starts on the chip pans the map: only a press that stayed put opens the page
  const down = useRef<Pt | null>(null);
  const up = useRef<Pt | null>(null);
  return (
    <Touch
      testID="map-attribution"
      onLayout={onHeight ? (e) => onHeight(e.nativeEvent.layout.height) : undefined}
      accessibilityRole="link"
      accessibilityLabel={label}
      hitSlop={{ top: 12, bottom: 12, left: 8, right: 8 }}
      onPressIn={(e) => { down.current = { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY }; up.current = null; }}
      onPressOut={(e) => { up.current = { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY }; }}
      // a phone without a browser (or a refused link) says so instead of doing nothing
      onPress={() => { if (!isStillTap(down.current, up.current)) return; Linking.openURL('https://www.openstreetmap.org/copyright').catch(() => Alert.alert(t('map.attribution.openFailed'))); }}
      style={{ position: 'absolute', left, bottom, maxWidth, minHeight: 24, justifyContent: 'center', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8, backgroundColor: colors.surface0, borderWidth: 1, borderColor: colors.borderSubtle }}
    >
      <Text numberOfLines={2} maxFontSizeMultiplier={1.2} style={[typography.caption, { color: colors.ink2 }]}>{label}</Text>
    </Touch>
  );
};
