import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { Clock } from 'phosphor-react-native/lib/module/icons/Clock';
import { useTheme } from '../theme/scale';
import { serverNow } from '../services/serverClock';
import { Touch } from './Touch';
import { GLYPH_ROOM } from './Button';

/** "now" that changes once a minute: enough for words that never tick by the second (state/freshness.ts) */
export function useMinuteNow(): number {
  const [now, setNow] = useState(() => serverNow());
  useEffect(() => {
    const id = setInterval(() => setNow(serverNow()), 60000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/** The strip under the title of a list or a detail when the picture is not fresh (next.md section 5): 40 dp at least, the dim surface, a
 *  clock 20 and one line of words. Shown only when something is worth saying; the norm has no noise. `onRetry` adds the one quiet action. */
export const FreshStrip: React.FC<{ text: string; onRetry?: () => void; retryLabel?: string; margin?: number; testID?: string }> = ({ text, onRetry, retryLabel, margin = 16, testID }) => {
  const { colors, typography, radius } = useTheme();
  return (
    <View testID={testID} accessibilityLiveRegion="polite" style={{ minHeight: 40, flexDirection: 'row', alignItems: 'center', columnGap: 8, paddingLeft: margin, paddingRight: onRetry ? margin - 8 : margin, paddingVertical: 4, backgroundColor: colors.surface1 }}>
      <Clock size={20} color={colors.ink} weight="regular" />
      <Text style={[typography.bodySm, { flex: 1, minWidth: 0, color: colors.ink, paddingVertical: 4 }]}>{text}</Text>
      {onRetry && retryLabel ? (
        <Touch radius={radius.btnSm} onPress={onRetry} accessibilityRole="button" hitSlop={{ top: 4, bottom: 4, left: 0, right: 0 }} style={{ minHeight: 40, minWidth: 48, justifyContent: 'center', paddingHorizontal: 12 }}>
          <Text style={[typography.labelL, { color: colors.primary, paddingHorizontal: GLYPH_ROOM }]}>{retryLabel}</Text>
        </Touch>
      ) : null}
    </View>
  );
};

/** The quiet last line of the map sheet: no mark when the data is live, a clock otherwise, and the words. A live region, so a change of state is said once. */
export const FreshLine: React.FC<{ live: boolean; text: string; paddingLeft: number; paddingRight: number; testID?: string }> = ({ live, text, paddingLeft, paddingRight, testID }) => {
  const { colors, typography } = useTheme();
  return (
    <View testID={testID} accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center', columnGap: 8, paddingLeft, paddingRight, paddingVertical: 4, minHeight: 32 }}>
      {/* live data: just the words (green already means "in the zone" on the map); a clock only when the data is not live */}
      {live ? null : <Clock size={20} color={colors.ink} weight="regular" />}
      <Text style={[typography.caption, { flex: 1, minWidth: 0, color: live ? colors.ink2 : colors.ink, fontWeight: '400' }]}>{text}</Text>
    </View>
  );
};
