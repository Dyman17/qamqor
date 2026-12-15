import React from 'react';
import { View } from 'react-native';
import { useTheme } from '../theme/scale';

/** A strip of equal divisions, the done ones in the accent (steer: three steps). One accessible element: the caller gives the words ("Шаг 2 из 3"). */
export const Steps: React.FC<{ total: number; current: number; label: string; margin?: number }> = ({ total, current, label, margin = 16 }) => {
  const { colors } = useTheme();
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} accessibilityValue={{ min: 1, max: total, now: current }} style={{ flexDirection: 'row', columnGap: 4, paddingHorizontal: margin }}>
      {Array.from({ length: total }, (_, i) => (
        <View key={i} style={{ flex: 1, height: 4, borderRadius: 2, backgroundColor: i < current ? colors.primary : colors.tonalPressed }} />
      ))}
    </View>
  );
};
