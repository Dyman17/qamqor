import React from 'react';
import { View, Text, TouchableOpacity, ActivityIndicator } from 'react-native';
import { useTheme } from './theme/scale';
import { useI18n } from './i18n/provider';
import type { TFn } from './i18n/types';
import Svg, { Circle, Polygon } from 'react-native-svg';
import { shapePoints, statusShape } from './services/statusShape';

/** Loading / error / empty states shared by list screens. */
export const StateBox: React.FC<{
  loading?: boolean;
  error?: string | null;
  empty?: string | null;
  onRetry?: () => void;
  emptyAction?: React.ReactNode;
}> = ({ loading, error, empty, onRetry, emptyAction }) => {
  const { colors, spacing, typography, radius, sizes } = useTheme();
  const { t } = useI18n();
  if (loading) {
    return (
      <View style={{ padding: spacing.xl, alignItems: 'center' }}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }
  if (error) {
    return (
      <View style={{ padding: spacing.lg, gap: spacing.md, alignItems: 'center' }}>
        <Text style={[typography.body, { color: colors.signal, textAlign: 'center' }]}>{error}</Text>
        {onRetry && (
          <TouchableOpacity
            onPress={onRetry}
            accessibilityRole="button"
            style={{
              minHeight: Math.max(48, sizes.touch),
              paddingHorizontal: spacing.lg,
              borderRadius: radius.btn,
              backgroundColor: colors.primary,
              justifyContent: 'center',
            }}
          >
            <Text style={[typography.bodyL, { color: colors.onPrimary }]}>{t('common.retry')}</Text>
          </TouchableOpacity>
        )}
      </View>
    );
  }
  if (empty) {
    return (
      <View style={{ padding: spacing.xl, gap: spacing.md }}>
        <Text style={[typography.body, { color: colors.ink2, textAlign: 'center' }]}>{empty}</Text>
        {emptyAction}
      </View>
    );
  }
  return null;
};

export const DemoBadge: React.FC = () => {
  const { colors, spacing, typography, radius } = useTheme();
  const { t } = useI18n();
  return (
    <View style={{ backgroundColor: colors.warning, paddingHorizontal: spacing.sm, paddingVertical: 2, borderRadius: radius.pill }}>
      <Text style={[typography.caption, { color: colors.onPrimary, fontWeight: '700' }]}>{t('demo.badge')}</Text>
    </View>
  );
};

/** The status mark of a list row: shape + colour (never colour alone). Decorative for a screen reader: the row says the status in words. */
export const StatusMark: React.FC<{ status: string; color: string; size: number }> = ({ status, color, size }) => {
  const shape = statusShape(status);
  const { colors } = useTheme();
  return (
    <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={{ width: size, height: size }}>
      <Svg width={size} height={size} viewBox="0 0 100 100">
        {shape === 'circle' ? (
          <Circle cx="50" cy="50" r="42" fill={color} stroke={colors.ink} strokeWidth="6" />
        ) : (
          <Polygon points={shapePoints(shape)} fill={color} stroke={colors.ink} strokeWidth="6" strokeLinejoin="round" />
        )}
      </Svg>
    </View>
  );
};

const STATUS_KEYS = { ok: 'status.ok', danger: 'status.danger', warning: 'status.warning', offline: 'status.offline' } as const;
const CONN_KEYS = { ONLINE: 'conn.ONLINE', OFFLINE: 'conn.OFFLINE', UNASSIGNED: 'conn.UNASSIGNED' } as const;
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Animal status label; a status this version does not know gets a neutral line, never the raw enum. */
export const statusLabel = (t: TFn, s: string): string => t(has(STATUS_KEYS, s) ? STATUS_KEYS[s as keyof typeof STATUS_KEYS] : 'status.unknown');
/** Collar connection label. */
export const connLabel = (t: TFn, s: string): string => t(has(CONN_KEYS, s) ? CONN_KEYS[s as keyof typeof CONN_KEYS] : 'conn.unknown');
