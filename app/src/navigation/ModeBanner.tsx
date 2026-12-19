import React from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { Banner } from '../ui/Feedback';
import { useClockWrong } from '../services/useClockWrong';
import type { Banner as BannerKind } from '../state/farmMode';
import type { SaveIssue } from '../state/sessionCore';

/**
 * The notice bar above the navigation: the demo warning (amber), or the neutral "mode not confirmed" notice (never claims REAL).
 * It owns the top, left and right insets while it is shown; screens then add only their own gap (useTopPad).
 */
export const ModeBanner: React.FC<{ kind: BannerKind | null; save: SaveIssue; onRetry: () => void }> = ({ kind, save, onRetry }) => {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { t } = useI18n();
  const clockWrong = useClockWrong();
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
  const first = demo ? colors.warningContainer : colors.surface1;
  return (
    <View style={{ paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right, backgroundColor: kind ? first : colors.surface1 }}>
      {clockWrong ? <Banner kind="neutral" text={t('clock.wrong')} /> : null}
      {kind ? <Banner alert kind={demo ? 'warning' : 'neutral'} text={text} actionLabel={kind === 'FAILED' ? t('common.retry') : undefined} onAction={kind === 'FAILED' ? onRetry : undefined} /> : null}
      {saveText ? <Banner alert kind="neutral" text={saveText} /> : null}
    </View>
  );
};
