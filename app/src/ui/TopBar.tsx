import React from 'react';
import { Text, View } from 'react-native';
import type { Icon } from 'phosphor-react-native';
import { ArrowLeft } from 'phosphor-react-native/lib/module/icons/ArrowLeft';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { IconButton } from './Button';

/**
 * Top app bar (system.md 4.5): 64 high, the title 22/28 in one text that wraps instead of being cut. With a back arrow the title
 * starts at x = 56, without it at x = margin. `count` is the number after the title in the secondary colour ("Стадо 5").
 * `end` is the one quiet action at the right (a text button or an icon button). The status-bar inset is the screen's.
 */
export const TopBar: React.FC<{
  title: string;
  count?: string | null;
  /** a quiet second line under the title (body-m): the animal of the track screen */
  sub?: string;
  onBack?: () => void;
  backLabel?: string;
  /** the arrow by default; a cross (X) for a mode that is left (a selection) */
  backIcon?: Icon;
  backTestID?: string;
  end?: React.ReactNode;
  margin?: number;
  testID?: string;
  /** the heading, for a screen that moves screen-reader focus to it (a detail pane) */
  headingRef?: React.Ref<Text>;
}> = ({ title, count, sub, onBack, backLabel, backIcon, backTestID, end, margin = 16, testID, headingRef }) => {
  const { colors, typography, sizes } = useTheme();
  const { t } = useI18n();
  return (
    <View testID={testID} style={{ minHeight: sizes.bar, flexDirection: 'row', alignItems: 'center', paddingLeft: 4, columnGap: 4 }}>
      {onBack ? <IconButton icon={backIcon ?? ArrowLeft} label={backLabel ?? t('common.back')} onPress={onBack} color={colors.ink} testID={backTestID} /> : null}
      <View style={{ flex: 1, minWidth: 0, paddingLeft: onBack ? 0 : margin - 4, paddingVertical: 8 }}>
        <Text ref={headingRef} accessibilityRole="header" {...({ tabIndex: -1 } as object)} style={typography.title1}>
          {title}
          {count ? <Text style={{ color: colors.ink2 }}>{` ${count}`}</Text> : null}
        </Text>
        {sub ? <Text style={[typography.bodySm, { color: colors.ink2 }]}>{sub}</Text> : null}
      </View>
      {end ? <View style={{ paddingRight: margin === 16 ? 8 : margin - 4 }}>{end}</View> : null}
    </View>
  );
};
