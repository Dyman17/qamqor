import React from 'react';
import { View, Text, TouchableOpacity, ActivityIndicator } from 'react-native';
import { useTheme } from './theme/scale';
import { useI18n } from './i18n/provider';
import type { TFn } from './i18n/types';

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

const STATUS_KEYS = { ok: 'status.ok', danger: 'status.danger', warning: 'status.warning', offline: 'status.offline' } as const;
const CONN_KEYS = { ONLINE: 'conn.ONLINE', OFFLINE: 'conn.OFFLINE', UNASSIGNED: 'conn.UNASSIGNED' } as const;
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Animal status label; a status this version does not know gets a neutral line, never the raw enum. */
export const statusLabel = (t: TFn, s: string): string => t(has(STATUS_KEYS, s) ? STATUS_KEYS[s as keyof typeof STATUS_KEYS] : 'status.unknown');
/** Collar connection label. */
export const connLabel = (t: TFn, s: string): string => t(has(CONN_KEYS, s) ? CONN_KEYS[s as keyof typeof CONN_KEYS] : 'conn.unknown');
