import React from 'react';
import { View, Text, TouchableOpacity } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import type { Banner } from '../state/farmMode';
import type { SaveIssue } from '../state/sessionCore';

/**
 * The notice bar above the navigation: the demo warning, or the neutral "mode not confirmed" notice (never claims REAL).
 * It owns the top, left and right insets while it is shown; screens then add only their own gap (useTopPad).
 */
export const ModeBanner: React.FC<{ kind: Banner | null; save: SaveIssue; onRetry: () => void }> = ({ kind, save, onRetry }) => {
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
          : t('notice.mode.checking');
  const saveText = save === 'oldMayReturn' ? t('notice.save.oldMayReturn') : save === 'restartLogin' ? t('notice.save.restartLogin') : null;
  // one container owns the inset; the two notices are independent rows inside it and both stay visible
  const row = (key: string, bg: string, label: string, retry: boolean) => (
    <View
      key={key}
      accessibilityRole="alert"
      style={{ backgroundColor: bg, paddingVertical: 4, paddingLeft: insets.left + spacing.lg, paddingRight: insets.right + spacing.lg, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', columnGap: spacing.md }}
    >
      <Text style={[typography.caption, { color: colors.onPrimary, fontWeight: '700', textAlign: 'center', flexShrink: 1 }]}>{label}</Text>
      {retry && (
        <TouchableOpacity accessibilityRole="button" onPress={onRetry} style={{ minHeight: 48, minWidth: 48, justifyContent: 'center', paddingHorizontal: spacing.md }}>
          <Text style={[typography.caption, { color: colors.onPrimary, fontWeight: '700', textDecorationLine: 'underline' }]}>{t('common.retry')}</Text>
        </TouchableOpacity>
      )}
    </View>
  );
  return (
    <View style={{ paddingTop: insets.top, backgroundColor: demo ? colors.warning : colors.ink2 }}>
      {kind && row('mode', demo ? colors.warning : colors.ink2, text, kind === 'FAILED')}
      {saveText && row('save', colors.ink2, saveText, false)}
    </View>
  );
};
