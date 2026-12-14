import React from 'react';
import { View, Text, ScrollView, TouchableOpacity } from 'react-native';
import { CommonActions } from '@react-navigation/native';
import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { Gear } from 'phosphor-react-native/lib/module/icons/Gear';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { useTopPad } from '../state/useTopPad';
import { BAR, BAR_CELL, RAIL, RAIL_CELL, badgeText, type Layout } from './layout';

/**
 * The navigation of the Main tabs: a floating bottom bar (W < 600) or a left rail (W >= 600). One component, one
 * Tab.Navigator: only `tabBarPosition` and `layout` change, so crossing 600 never remounts the screens.
 * Inset owners: the bar owns the bottom inset (and its 12 dp gap); the rail owns the top (through useTopPad, so the demo
 * banner is respected) and the bottom inset. Left/right insets belong to the stack screen that holds the tabs.
 */
export const AdaptiveBar: React.FC<BottomTabBarProps & { layout: Layout; bottomInset: number }> = ({ state, descriptors, navigation, layout, bottomInset }) => {
  const { colors, spacing, typography, radius, hit } = useTheme();
  const { t } = useI18n();
  const topPad = useTopPad(spacing.lg);
  const rail = layout.navKind === 'rail';

  const items = state.routes.map((route, index) => {
    const { options } = descriptors[route.key];
    const focused = state.index === index;
    const label = typeof options.tabBarLabel === 'string' ? options.tabBarLabel : (options.title ?? route.name);
    const badge = typeof options.tabBarBadge === 'number' ? options.tabBarBadge : null;
    const color = focused ? colors.onPrimary : colors.navText;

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
    const onLongPress = () => navigation.emit({ type: 'tabLongPress', target: route.key });

    return (
      <TouchableOpacity
        key={route.key}
        accessibilityRole="tab"
        accessibilityState={{ selected: focused }}
        aria-selected={focused}
        accessibilityLabel={badge ? `${label}, ${badgeText(badge)}` : label}
        testID={`tab-${route.name}`}
        onPress={onPress}
        onLongPress={onLongPress}
        hitSlop={hit(48)}
        activeOpacity={0.8}
        style={[
          {
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: rail ? radius.md : radius.nav,
            backgroundColor: focused ? colors.primaryLift : 'transparent',
            paddingVertical: spacing.sm,
            paddingHorizontal: spacing.xs,
          },
          rail ? { minWidth: RAIL_CELL.minWidth, minHeight: RAIL_CELL.minHeight, alignSelf: 'center' } : { flex: 1, minWidth: BAR_CELL.minWidth, minHeight: BAR_CELL.minHeight },
        ]}
      >
        <View>
          {options.tabBarIcon?.({ focused, color, size: RAIL.icon })}
          {badge ? (
            <View
              style={{
                position: 'absolute',
                top: -spacing.xs,
                right: -spacing.sm,
                minWidth: 18,
                height: 18,
                paddingHorizontal: 4,
                borderRadius: 9,
                backgroundColor: colors.signalMap,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Text style={{ color: colors.ink, fontSize: 11, lineHeight: 14, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{badgeText(badge)}</Text>
            </View>
          ) : null}
        </View>
        {/* the label wraps and the cell grows with the system font size; the font is never shrunk to fit */}
        <Text
          style={{
            color,
            textAlign: 'center',
            fontSize: rail ? Math.max(RAIL.label, typography.nav.fontSize) : typography.nav.fontSize,
            lineHeight: rail ? Math.max(18, typography.nav.lineHeight) : typography.nav.lineHeight,
            fontWeight: typography.nav.fontWeight,
            marginTop: 2,
          }}
        >
          {label}
        </Text>
      </TouchableOpacity>
    );
  });

  if (!rail) {
    return (
      <View
        accessibilityRole="tablist"
        style={{
          backgroundColor: colors.surface0,
          paddingHorizontal: layout.nav.barSideGap,
          paddingTop: spacing.xs,
          paddingBottom: layout.nav.barBottomGap + bottomInset,
        }}
      >
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'stretch',
            minHeight: BAR.height,
            backgroundColor: colors.surface3,
            borderRadius: radius.nav,
            padding: spacing.xs,
          }}
        >
          {items}
        </View>
      </View>
    );
  }

  return (
    <View
      accessibilityRole="tablist"
      style={{
        width: layout.nav.railTotal,
        paddingHorizontal: RAIL.margin,
        paddingTop: topPad,
        paddingBottom: RAIL.margin + bottomInset,
        backgroundColor: colors.surface0,
      }}
    >
      <ScrollView
        scrollEnabled
        showsVerticalScrollIndicator={false}
        style={{ flex: 1, backgroundColor: colors.surface3, borderRadius: radius.nav }}
        contentContainerStyle={{ flexGrow: 1, justifyContent: 'space-between', paddingVertical: spacing.md, gap: spacing.md }}
      >
        <View style={{ gap: spacing.sm }}>{items}</View>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={t('settings.title')}
          testID="rail-settings"
          hitSlop={hit(48)}
          onPress={() => navigation.getParent()?.navigate('Settings' as never)}
          style={{
            alignSelf: 'center',
            alignItems: 'center',
            justifyContent: 'center',
            minWidth: RAIL_CELL.minWidth,
            minHeight: RAIL_CELL.minHeight,
            borderRadius: radius.md,
            paddingVertical: spacing.sm,
            paddingHorizontal: spacing.xs,
          }}
        >
          <Gear color={colors.navText} size={RAIL.icon} weight="regular" />
          <Text style={{ color: colors.navText, textAlign: 'center', fontSize: Math.max(RAIL.label, typography.nav.fontSize), lineHeight: 18, fontWeight: typography.nav.fontWeight, marginTop: 2 }}>
            {t('settings.title')}
          </Text>
        </TouchableOpacity>
      </ScrollView>
    </View>
  );
};
