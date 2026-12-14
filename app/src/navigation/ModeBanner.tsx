import React from 'react';
import { View, Text, TouchableOpacity } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import type { Banner } from '../state/farmMode';

/**
 * The notice bar above the navigation: the demo warning, or the neutral "mode not confirmed" notice (never claims REAL).
 * It owns the top, left and right insets while it is shown; screens then add only their own gap (useTopPad).
 */
export const ModeBanner: React.FC<{ kind: Banner; onRetry: () => void }> = ({ kind, onRetry }) => {
  const { colors, spacing, typography, hit } = useTheme();
  const insets = useSafeAreaInsets();
  const { t } = useI18n();
  const demo = kind === 'AUTO' || kind === 'MANUAL';
  const text =
    kind === 'AUTO'
      ? t('demo.banner.AUTO')
      : kind === 'MANUAL'
        ? t('demo.banner.MANUAL')
        : kind === 'FAILED'
          ? t('notice.mode.failed')
          : kind === 'NOSAVE'
            ? t('notice.save.restartLogin')
            : kind === 'NOSAVE_OLD'
              ? t('notice.save.oldMayReturn')
              : t('notice.mode.checking');
  return (
    <View
      accessibilityRole="alert"
      style={{
        backgroundColor: demo ? colors.warning : colors.ink2,
        paddingTop: insets.top + 2,
        paddingBottom: 4,
        paddingLeft: insets.left + spacing.lg,
        paddingRight: insets.right + spacing.lg,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        flexWrap: 'wrap',
        columnGap: spacing.md,
      }}
    >
      <Text style={[typography.caption, { color: colors.onPrimary, fontWeight: '700', textAlign: 'center', flexShrink: 1 }]}>{text}</Text>
      {kind === 'FAILED' && (
        <TouchableOpacity
          accessibilityRole="button"
         
          onPress={onRetry}
          style={{ minHeight: 48, minWidth: 48, justifyContent: 'center', paddingHorizontal: spacing.md }}
        >
          <Text style={[typography.caption, { color: colors.onPrimary, fontWeight: '700', textDecorationLine: 'underline' }]}>{t('common.retry')}</Text>
        </TouchableOpacity>
      )}
    </View>
  );
};
