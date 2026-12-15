import React from 'react';
import { View, Text, ScrollView, Platform } from 'react-native';
import { CommonActions } from '@react-navigation/native';
import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { Gear } from 'phosphor-react-native/lib/module/icons/Gear';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { useTopPad } from '../state/useTopPad';
import { Fill } from '../ui/Fill';
import { Touch } from '../ui/Touch';
import { BAR, BAR_CELL, RAIL, RAIL_CELL, badgeText, tabAnnouncement, type Layout } from './layout';

/**
 * The navigation of the Main tabs (design v5, system.md 4.5): a flat white bottom bar 64 high (W < 600) or a white rail 96 wide on the
 * left (W >= 600), a hairline on the top / right edge. One component, one Tab.Navigator: only `tabBarPosition` and `layout`
 * change, so crossing 600 never remounts the screens. The active item has a pill 56 x 32 behind the icon only (the container
 * colour), a filled icon and a bold label. Inset owners: the bar owns the bottom inset; the rail owns the top (through useTopPad, so
 * the demo banner is respected) and the bottom inset. Left/right insets belong to the stack screen that holds the tabs.
 */
// a long word breaks inside the cell instead of widening it (Android breaks it itself; web needs the hint)
const breakWords = Platform.OS === 'web' ? ({ overflowWrap: 'anywhere' } as object) : null;

export const AdaptiveBar: React.FC<BottomTabBarProps & { layout: Layout; bottomInset: number }> = ({ state, descriptors, navigation, layout, bottomInset }) => {
  const { colors, spacing, typography, radius } = useTheme();
  const { t } = useI18n();
  const topPad = useTopPad(spacing.lg);
  const rail = layout.navKind === 'rail';

  /** the cell of a destination: the pill with the icon (and the badge), the label under it */
  const cell = (opts: { key: string; focused: boolean; label: string; icon: React.ReactNode; badge?: React.ReactNode; onPress: () => void; onLongPress?: () => void; a11y: string; testID: string; role: 'tab' | 'button' }) => (
    <Touch
      key={opts.key}
      radius={radius.lg}
      accessibilityRole={opts.role}
      accessibilityState={opts.role === 'tab' ? { selected: opts.focused } : undefined}
      {...(opts.role === 'tab' ? ({ 'aria-selected': opts.focused } as object) : {})}
      accessibilityLabel={opts.a11y}
      testID={opts.testID}
      onPress={opts.onPress}
      onLongPress={opts.onLongPress}
      style={[
        { alignItems: 'center', justifyContent: 'center', rowGap: 4, paddingVertical: 4 },
        rail ? { width: RAIL_CELL.minWidth, minHeight: RAIL_CELL.minHeight } : { flex: 1, minWidth: BAR_CELL.minWidth, minHeight: BAR.height },
      ]}
    >
      <View testID={opts.focused ? 'tab-pill' : undefined} style={{ width: 56, height: 32, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center' }}>
        <Fill color={opts.focused ? colors.primaryContainer : null} radius={radius.lg} />
        {opts.icon}
        {opts.badge}
      </View>
      {/* the label wraps and the cell grows; the font is never shrunk to fit. Only the tab labels are capped at 115 % of the system size: "Қарғыбаулар" has to fit 90 dp at 360 */}
      <Text
        maxFontSizeMultiplier={1.15}
        style={{
          ...breakWords,
          color: opts.focused ? colors.ink : colors.ink2,
          fontSize: typography.nav.fontSize,
          lineHeight: typography.nav.lineHeight,
          fontWeight: opts.focused ? '700' : '500',
          paddingHorizontal: 1,
        }}
      >
        {opts.label}
      </Text>
    </Touch>
  );

  const items = state.routes.map((route, index) => {
    const { options } = descriptors[route.key];
    const focused = state.index === index;
    const label = typeof options.tabBarLabel === 'string' ? options.tabBarLabel : (options.title ?? route.name);
    const badge = typeof options.tabBarBadge === 'number' ? options.tabBarBadge : null;
    // '?' = the count could not be read: not zero, and it says so in words too
    const unknown = options.tabBarBadge === '?';
    const color = focused ? colors.onPrimaryContainer : colors.ink2;

    const onPress = () => {
      const event = navigation.emit({
        type: 'tabPress',
        target: route.key,
        canPreventDefault: true,
        data: { behavior: { scrollToTop: focused, popToTop: focused } },
      });
      if (!focused && !event.defaultPrevented) {
        navigation.dispatch({ ...CommonActions.navigate(route.name, route.params), target: state.key });
      }
    };
    return cell({
      key: route.key,
      focused,
      label,
      icon: options.tabBarIcon?.({ focused, color, size: RAIL.icon }),
      badge:
        badge || unknown ? (
          <View style={{ position: 'absolute', left: 30, top: 0, minWidth: 16, minHeight: 16, paddingHorizontal: 4, borderRadius: radius.sm, backgroundColor: colors.danger, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ color: colors.onPrimary, fontSize: 11, lineHeight: 16, fontWeight: '500', fontVariant: ['tabular-nums'], paddingHorizontal: 1 }}>{unknown ? '?' : badgeText(badge as number)}</Text>
          </View>
        ) : null,
      onPress,
      onLongPress: () => navigation.emit({ type: 'tabLongPress', target: route.key }),
      a11y: unknown ? `${label}, ${t('nav.badgeUnknown')}` : tabAnnouncement(label, badge),
      testID: `tab-${route.name}`,
      role: 'tab',
    });
  });

  if (!rail) {
    return (
      <View
        accessibilityRole="tablist"
        style={{ flexDirection: 'row', alignItems: 'stretch', minHeight: BAR.height + bottomInset, paddingBottom: bottomInset, backgroundColor: colors.surface0, borderTopWidth: 1, borderTopColor: colors.borderSubtle }}
      >
        {items}
      </View>
    );
  }

  return (
    <View
      accessibilityRole="tablist"
      style={{ width: layout.nav.railTotal, paddingTop: topPad, paddingBottom: spacing.lg + bottomInset, backgroundColor: colors.surface0, borderRightWidth: 1, borderRightColor: colors.borderSubtle }}
    >
      <ScrollView scrollEnabled showsVerticalScrollIndicator={false} style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, justifyContent: 'space-between', rowGap: spacing.xs }}>
        <View style={{ rowGap: spacing.xs }}>{items}</View>
        {cell({
          key: 'settings',
          focused: false,
          label: t('settings.title'),
          icon: <Gear color={colors.ink2} size={RAIL.icon} weight="regular" />,
          onPress: () => navigation.getParent()?.navigate('Settings' as never),
          a11y: t('settings.title'),
          testID: 'rail-settings',
          role: 'button',
        })}
      </ScrollView>
    </View>
  );
};
