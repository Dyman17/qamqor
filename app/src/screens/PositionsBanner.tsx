import React, { useMemo } from 'react';
import { View, Text } from 'react-native';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { computeHeadline } from '../services/positionsHeadline';
import { headlineWarning } from '../services/hw';
import type { Animal, Gateway, AlertItem } from '../types';

/**
 * Honest note above the herd: shown only when positions may be outdated (a base is offline, a collar has been silent, a critical alert is open)
 * or not every animal is confirmed in place. It never says "all in place" itself.
 */
export const PositionsBanner: React.FC<{ animals: Animal[]; gateways: Gateway[] | null; alerts?: AlertItem[] }> = ({ animals, gateways, alerts = [] }) => {
  const { colors, spacing, typography, radius } = useTheme();
  const { t, fmt } = useI18n();
  const text = useMemo(() => {
    const h = computeHeadline(animals, gateways, alerts, Date.now());
    return headlineWarning(h, h.counts.danger > 0 ? [t('headline.outside', { n: h.counts.danger })] : [], t, fmt);
  }, [animals, gateways, alerts, t, fmt]);
  if (!text) return null;
  return (
    <View
      accessibilityRole="alert"
      style={{ backgroundColor: colors.surface1, borderRadius: radius.md, borderLeftWidth: 4, borderLeftColor: colors.warning, padding: spacing.md, marginBottom: spacing.md }}
    >
      <Text style={[typography.caption, { color: colors.ink }]}>{text}</Text>
    </View>
  );
};
