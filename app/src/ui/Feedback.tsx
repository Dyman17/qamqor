import React, { useEffect, useRef } from 'react';
import { Animated, Text, View } from 'react-native';
import type { Icon } from 'phosphor-react-native';
import { WarningCircle } from 'phosphor-react-native/lib/module/icons/WarningCircle';
import { Info } from 'phosphor-react-native/lib/module/icons/Info';
import { useTheme } from '../theme/scale';
import { Touch } from './Touch';
import { GLYPH_ROOM } from './Button';
import { BIG_FONT, Divider } from './Rows';
import { useFontScale } from './useFontScale';
import { motion, useReducedMotion } from './motion';

/** Banner (system.md 4.6): an icon, what happened and what to do in words, one quiet action. Neutral (the dim surface), an error (the red
 *  container) or a warning (the amber container: the demo data notice). */
export const Banner: React.FC<{
  kind?: 'neutral' | 'danger' | 'warning';
  text: string;
  actionLabel?: string;
  onAction?: () => void;
  icon?: Icon;
  testID?: string;
  actionTestID?: string;
  /** a second quiet action under the first (e.g. "retry" and "to the herd") */
  action2Label?: string;
  onAction2?: () => void;
  action2TestID?: string;
  /** announced at once by a screen reader (default: yes for a warning and an error, no for a neutral one) */
  alert?: boolean;
  /** a card over a map: white, radius 16, the e2 shadow (system.md 5: the map banner) */
  floating?: boolean;
  /** a permanent system note that is not about an animal (e.g. "push are not delivered yet"): 48 dp at most for one or two lines, a 20 dp icon, no amber */
  compact?: boolean;
  /** a banner over a map at a large system font: only this headline is shown, the action stays beside it, the full `text` goes to the screen reader (the map must stay visible) */
  shortText?: string;
}> = ({ kind = 'neutral', text, actionLabel, onAction, icon, testID, actionTestID, action2Label, onAction2, action2TestID, alert, floating, compact, shortText }) => {
  const { colors, typography, radius, elevation } = useTheme();
  const danger = kind === 'danger';
  const Glyph = icon ?? (kind === 'neutral' ? Info : WarningCircle);
  const fg = danger ? colors.onDangerContainer : colors.ink;
  const hasAction = !!((actionLabel && onAction) || (action2Label && onAction2));
  // at a large system font the text beside an action is squeezed to one word per line: the action goes under the text, from the text's edge
  const fontScale = useFontScale();
  const big = fontScale >= BIG_FONT;
  const short = big && !!shortText;
  const stack = hasAction && big && !short;
  return (
    <View
      testID={testID}
      accessibilityLabel={short ? text : undefined}
      accessibilityRole={(alert ?? kind !== 'neutral') ? 'alert' : undefined}
      style={{
        minHeight: compact ? 48 : 56,
        flexDirection: 'row',
        flexWrap: stack ? 'wrap' : 'nowrap',
        alignItems: 'center',
        columnGap: compact ? 12 : 16, // the icon in the 16..40 column, the text on the 56 edge like every list row
        paddingVertical: compact ? 4 : 8,
        paddingLeft: 16,
        paddingRight: (actionLabel && onAction) || (action2Label && onAction2) ? 4 : 16,
        backgroundColor: floating ? colors.surface0 : danger ? colors.dangerContainer : kind === 'warning' ? colors.warningContainer : colors.surface1,
        ...(floating ? { borderRadius: radius.lg, boxShadow: elevation.e2 } : null),
      }}
    >
      <Glyph size={compact ? 20 : 24} color={fg} weight="regular" />
      <Text style={[typography.bodySm, { flex: 1, minWidth: 0, color: fg, paddingVertical: compact ? 0 : 8 }]}>{short ? shortText : text}</Text>
      {hasAction ? (
        <View style={stack ? { width: '100%', alignItems: 'flex-start', paddingLeft: (compact ? 20 : 24) + (compact ? 12 : 16) } : { alignItems: 'flex-end' }}>
      {actionLabel && onAction ? (
        <Touch
          radius={radius.btnSm}
          onPress={onAction}
          testID={actionTestID}
          accessibilityRole="button"
          hitSlop={{ top: 4, bottom: 4 }}
          style={{ minHeight: 40, minWidth: 48, justifyContent: 'center', paddingHorizontal: 12 }}
        >
          <Text style={[typography.labelL, { color: fg, paddingHorizontal: GLYPH_ROOM }]}>{actionLabel}</Text>
        </Touch>
      ) : null}
          {action2Label && onAction2 ? (
            <Touch
              radius={radius.btnSm}
              onPress={onAction2}
              testID={action2TestID}
              accessibilityRole="button"
              hitSlop={{ top: 4, bottom: 4 }}
              style={{ minHeight: 40, minWidth: 48, justifyContent: 'center', paddingHorizontal: 12 }}
            >
              <Text style={[typography.labelL, { color: fg, paddingHorizontal: GLYPH_ROOM }]}>{action2Label}</Text>
            </Touch>
          ) : null}
        </View>
      ) : null}
    </View>
  );
};

/** Empty state (system.md 4.6): an icon 48, a title, one sentence, one action; all from the left edge of the text (x = 56), never centred. */
export const EmptyState: React.FC<{ icon: Icon; title: string; text?: string; action?: React.ReactNode; margin?: number; testID?: string }> = ({ icon: Glyph, title, text, action, margin = 16, testID }) => {
  const { colors, typography } = useTheme();
  return (
    <View testID={testID} style={{ alignItems: 'flex-start', rowGap: 8, paddingTop: 48, paddingBottom: 24, paddingLeft: margin + 40, paddingRight: margin }}>
      <Glyph size={48} color={colors.ink2} weight="regular" />
      <Text accessibilityRole="header" style={[typography.title2, { marginTop: 8 }]}>
        {title}
      </Text>
      {text ? <Text style={[typography.body, { color: colors.ink2 }]}>{text}</Text> : null}
      {action ? <View style={{ marginTop: 8 }}>{action}</View> : null}
    </View>
  );
};

/** Skeleton rows while a list loads: a circle and two bars per row, a divider between. Static: nothing flickers, reduced motion or not. */
export const Skeleton: React.FC<{ rows?: number; margin?: number; label?: string }> = ({ rows = 6, margin = 16, label }) => {
  const { colors, radius } = useTheme();
  const bar = { height: 16, borderRadius: radius.xs, backgroundColor: colors.tonalPressed };
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} importantForAccessibility="yes">
      {Array.from({ length: rows }, (_, i) => (
        <View key={i}>
          {i > 0 ? <Divider inset={margin + 40} /> : null}
          <View style={{ flexDirection: 'row', columnGap: 16, paddingVertical: 12, paddingHorizontal: margin, minHeight: 72 }}>
            <View style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: colors.tonalPressed }} />
            <View style={{ flex: 1, rowGap: 8, paddingTop: 4 }}>
              <View style={[bar, { width: 128 }]} />
              <View style={[bar, { width: '65%', maxWidth: 205 }]} />
            </View>
          </View>
        </View>
      ))}
    </View>
  );
};

/** Message (snackbar): only to confirm what was done. 48 high, radius 4, dark, over the bottom bar; goes away by itself. */
export const Snackbar: React.FC<{ message: string | null; onDone: () => void; bottom?: number; ms?: number; margin?: number; testID?: string }> = ({ message, onDone, bottom = 16, ms = 4000, margin = 16, testID }) => {
  const { colors, typography, radius, elevation } = useTheme();
  const reduced = useReducedMotion();
  const a = useRef(new Animated.Value(0)).current;
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (!message) return;
    a.setValue(0);
    Animated.timing(a, { toValue: 1, duration: reduced ? motion.reducedMs : motion.enterMs, easing: motion.enter, useNativeDriver: motion.native }).start();
    const hide = setTimeout(() => {
      Animated.timing(a, { toValue: 0, duration: reduced ? motion.reducedMs : motion.exitMs, easing: motion.exit, useNativeDriver: motion.native }).start(() => done.current());
    }, ms);
    return () => clearTimeout(hide);
  }, [message, ms, reduced, a]);
  if (!message) return null;
  return (
    <Animated.View
      testID={testID}
      accessibilityLiveRegion="polite"
      pointerEvents="none"
      style={{
        position: 'absolute',
        left: margin,
        right: margin,
        bottom,
        minHeight: 48,
        justifyContent: 'center',
        paddingHorizontal: 16,
        paddingVertical: 12,
        borderRadius: radius.xs,
        backgroundColor: colors.snackbar,
        boxShadow: elevation.e3,
        opacity: a,
        transform: reduced ? [] : [{ translateY: a.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }],
      }}
    >
      <Text style={[typography.bodySm, { color: colors.onSnackbar }]}>{message}</Text>
    </Animated.View>
  );
};
