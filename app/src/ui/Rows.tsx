import React from 'react';
import { Text, View } from 'react-native';
import type { AccessibilityRole, AccessibilityState, StyleProp, ViewStyle } from 'react-native';
import { useTheme } from '../theme/scale';
import { Touch } from './Touch';
import { useFontScale } from './useFontScale';

/** from this system font scale a time or a value moves under the text instead of beside it (system.md section 2) */
export const BIG_FONT = 1.5;

/** Hairline divider, inset like a Material list divider: `inset` is the left edge (56 = the text edge of a row, 16 + 40; 0 = from the screen edge),
 *  and the right end stops 16 short of the edge, where the rows' own right margin is (design audit 2026-12-16, TOP-2: one right edge). */
export const Divider: React.FC<{ inset?: number; right?: number; style?: StyleProp<ViewStyle> }> = ({ inset = 0, right = 16, style }) => {
  const { colors } = useTheme();
  return <View importantForAccessibility="no" style={[{ height: 1, marginLeft: inset, marginRight: right, backgroundColor: colors.borderSubtle }, style]} />;
};

export interface ListRowProps {
  /** the 24 dp column at x = margin (an icon, a status mark, a checkbox) */
  leading?: React.ReactNode;
  /** the text column (from x = margin + 40) */
  children: React.ReactNode;
  /** at the right, aligned with the first line (a time); under the text from a 150 % font scale */
  trailing?: React.ReactNode;
  onPress?: () => void;
  onLongPress?: () => void;
  /** one line row: 56 high and centred; otherwise the content decides, 72 at least */
  single?: boolean;
  /** the selected row of a two-pane list: the dim surface */
  selected?: boolean;
  /** side margin: 16 on a phone and in the list pane, 24 in a detail pane */
  margin?: number;
  testID?: string;
  accessibilityRole?: AccessibilityRole;
  accessibilityLabel?: string;
  accessibilityState?: AccessibilityState;
  style?: StyleProp<ViewStyle>;
  [aria: `aria-${string}`]: unknown;
}

/** List row of design v5 (system.md 4.4): on the plain surface, a divider from the text edge, never a card. The name is never cut. */
export const ListRow: React.FC<ListRowProps> = ({ leading, children, trailing, onPress, onLongPress, single, selected, margin = 16, testID, accessibilityRole, accessibilityLabel, accessibilityState, style, ...aria }) => {
  const { colors } = useTheme();
  const fontScale = useFontScale();
  const big = fontScale >= BIG_FONT;
  const body = (
    <>
      {leading !== undefined ? <View style={{ width: 24, minHeight: 24 * Math.max(1, fontScale), alignItems: 'center', justifyContent: 'center' }}>{leading}</View> : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        {children}
        {big && trailing ? <View style={{ marginTop: 4 }}>{trailing}</View> : null}
      </View>
      {!big && trailing ? <View style={{ minHeight: 24 * Math.max(1, fontScale), justifyContent: 'center' }}>{trailing}</View> : null}
    </>
  );
  const layout: ViewStyle = {
    minHeight: single ? 56 : 72,
    flexDirection: 'row',
    alignItems: single ? 'center' : 'flex-start',
    columnGap: 16,
    paddingVertical: single ? 8 : 12,
    paddingHorizontal: margin,
    backgroundColor: selected ? colors.surface1 : undefined,
  };
  if (!onPress && !onLongPress) return <View testID={testID} style={[layout, style]}>{body}</View>;
  return (
    <Touch
      onPress={onPress}
      onLongPress={onLongPress}
      testID={testID}
      accessibilityRole={accessibilityRole ?? 'button'}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={accessibilityState}
      style={[layout, style]}
      {...(aria as object)}
    >
      {body}
    </Touch>
  );
};

/** "label: value" row (profile, details): the label column is 112 wide, all values start at one edge, label and value on one baseline. A long label (over 16
 *  characters) or a 150 % font puts the label over the value. */
export const LabelValueRow: React.FC<{ label: string; value: string; margin?: number; divider?: boolean; testID?: string; children?: React.ReactNode; /** the label above the value, one left edge (a profile) */ stacked?: boolean }> = ({ label, value, margin = 16, divider, testID, children, stacked }) => {
  const { colors, typography } = useTheme();
  const fontScale = useFontScale();
  const stack = stacked || label.length > 16 || fontScale >= BIG_FONT;
  return (
    <View testID={testID} accessible={!children} accessibilityLabel={children ? undefined : `${label}: ${value}`} style={divider ? { borderTopWidth: 1, borderTopColor: colors.borderSubtle, marginLeft: margin, marginRight: margin } : { marginLeft: margin }}>
      <View style={{ minHeight: 56, flexDirection: stack ? 'column' : 'row', alignItems: stack ? 'stretch' : 'baseline', columnGap: 16, rowGap: stacked ? 0 : 4, paddingVertical: stacked ? 8 : 16, paddingRight: divider ? 0 : margin }}>
        <Text style={[typography.bodySm, { color: colors.ink2, width: stack ? undefined : 112 * Math.max(1, fontScale) }]}>{label}</Text>
        <Text style={[typography.body, typography.tabular, { flex: stack ? undefined : 1, minWidth: 0, color: colors.ink }]}>{value}</Text>
        {children}
      </View>
    </View>
  );
};

/** Section heading: title-m, 32 over it (8 when it is the first thing on the screen), 8 under it. */
export const SectionTitle: React.FC<{ children: string; first?: boolean; margin?: number; /** a number after the title in the secondary colour ("Базы 1") */ count?: string | number }> = ({ children, first, margin = 16, count }) => {
  const { colors, typography } = useTheme();
  return (
    // a section heading is quieter than the rows under it: 14/20 500 in the secondary ink (a row title is 16/24 500 in the main ink)
    <Text accessibilityRole="header" style={[typography.labelL, { color: colors.ink2, paddingTop: first ? 8 : 32, paddingBottom: 8, paddingHorizontal: margin }]}>
      {children}
      {count !== undefined && count !== '' ? <Text style={{ color: colors.ink2, fontWeight: '400' }}>{` · ${count}`}</Text> : null}
    </Text>
  );
};
