import React from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import type { Icon } from 'phosphor-react-native';
import { useTheme } from '../theme/scale';
import { useLayout } from '../navigation/useLayout';
import { RAIL_FROM } from '../navigation/layout';
import { Touch, type Layer } from './Touch';

/** Room on the Text itself for the last glyph's overhang: Android rounds the measured width to a pixel and the last column of a
 *  content-sized label can be lost ("Стадс", emulator run 49410697746). */
export const GLYPH_ROOM = 2;

/** filled: the one main action of a screen; tonal: second action; outlined: a second action next to the main one; text: quiet;
 *  danger: a quiet destructive text button; dangerFilled: only inside a confirmation dialog */
export type ButtonVariant = 'filled' | 'tonal' | 'outlined' | 'text' | 'danger' | 'dangerFilled';

export interface ButtonProps {
  label: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  /** lg = 56 (the main action of a phone), sm = 40 with a 48 touch zone. Text and danger buttons are always sm. */
  size?: 'lg' | 'sm';
  icon?: Icon;
  loading?: boolean;
  disabled?: boolean;
  /** full width on a phone, the width of the label (at least 200 for a main button) from 600 */
  block?: boolean;
  testID?: string;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * Button of design v5 (system.md 4.1). One line, grows with the label (a label too long for the width takes a second line, the
 * font is never shrunk). Pressed = a 12 % layer, loading = the label hidden, a ring in its place and the second tap ignored.
 * The label is centred by the container, never by textAlign (Android 15 measures centred text wrongly).
 */
export const Button: React.FC<ButtonProps> = ({ label, onPress, variant = 'filled', size = 'lg', icon: Glyph, loading, disabled, block, testID, accessibilityLabel, accessibilityHint, style }) => {
  const { colors, typography, radius } = useTheme();
  const wide = useLayout().w >= RAIL_FROM;
  const quiet = variant === 'text' || variant === 'danger';
  const small = size === 'sm' || quiet;
  const off = !!disabled;

  const filled = variant === 'filled' || variant === 'dangerFilled';
  const bg = off
    ? quiet || variant === 'outlined'
      ? 'transparent'
      : colors.tonalPressed
    : variant === 'filled'
      ? colors.primary
      : variant === 'dangerFilled'
        ? colors.danger
        : variant === 'tonal'
          ? colors.tonalPressed
          : 'transparent';
  const fg = off ? colors.disabledText : filled ? colors.onPrimary : variant === 'tonal' ? colors.ink : variant === 'danger' ? colors.danger : colors.primary;
  const layer: Layer = off ? 'dark' : filled ? 'light' : variant === 'outlined' ? 'primary' : 'dark';
  const text = small ? typography.labelL : typography.label;
  const glyph = small ? 20 : 24;
  const r = small ? radius.btnSm : radius.btn;

  return (
    <Touch
      radius={r}
      layer={layer}
      disabled={off || loading}
      onPress={loading || off ? undefined : onPress}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={loading ? { disabled: off, busy: true } : { disabled: off }}
      hitSlop={small ? { top: 4, bottom: 4 } : undefined}
      style={[
        {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          minHeight: small ? 40 : 56,
          minWidth: 48,
          paddingVertical: small ? 8 : 16,
          paddingLeft: quiet ? 12 : Glyph ? 16 : small ? 16 : 24,
          paddingRight: quiet ? 12 : small ? 16 : 24,
          backgroundColor: bg,
          alignSelf: block ? 'stretch' : 'flex-start', // a block button fills its column on every screen (a tablet button in the corner of a wide screen was the audit's TOP-3)
        },
        variant === 'outlined' ? { borderWidth: 1, borderColor: off ? colors.borderSubtle : colors.line } : null,
        style,
      ]}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', flexShrink: 1, opacity: loading ? 0 : 1 }}>
        {Glyph ? (
          <View style={{ marginRight: 8 }}>
            <Glyph size={glyph} color={fg} weight="regular" />
          </View>
        ) : null}
        <Text style={[text, { color: fg, flexShrink: 1, paddingHorizontal: GLYPH_ROOM }]}>{label}</Text>
      </View>
      {loading ? (
        <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' }}>
          <ActivityIndicator size={glyph} color={fg} />
        </View>
      ) : null}
    </Touch>
  );
};

/** Icon button: a 48 dp round zone, the icon (24) in its middle. A label for the screen reader is required. */
export const IconButton: React.FC<{
  icon: Icon;
  label: string;
  onPress?: () => void;
  /** default: the secondary ink */
  color?: string;
  disabled?: boolean;
  testID?: string;
  weight?: 'regular' | 'fill';
  style?: StyleProp<ViewStyle>;
}> = ({ icon: Glyph, label, onPress, color, disabled, testID, weight = 'regular', style }) => {
  const { colors, sizes } = useTheme();
  return (
    <Touch
      radius={sizes.touch / 2}
      onPress={onPress}
      disabled={disabled}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      style={[{ width: sizes.touch, height: sizes.touch, alignItems: 'center', justifyContent: 'center' }, style]}
    >
      <Glyph size={24} color={disabled ? colors.line : (color ?? colors.ink2)} weight={weight} />
    </Touch>
  );
};

/** FAB: the one creating action of a list. 56 high, radius 16, icon and a label (a FAB with a label is the only kind used). */
export const Fab: React.FC<{ label: string; icon: Icon; onPress: () => void; testID?: string; style?: StyleProp<ViewStyle> }> = ({ label, icon: Glyph, onPress, testID, style }) => {
  const { colors, typography, radius, elevation, sizes } = useTheme();
  return (
    <Touch
      radius={radius.lg}
      layer="light"
      onPress={onPress}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={[
        {
          minHeight: sizes.fab,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          paddingVertical: 16,
          paddingLeft: 16,
          paddingRight: 20,
          backgroundColor: colors.primary,
          boxShadow: elevation.e3,
        },
        style,
      ]}
    >
      <View style={{ marginRight: 8 }}>
        <Glyph size={24} color={colors.onPrimary} weight="regular" />
      </View>
      <Text style={[typography.labelL, { color: colors.onPrimary, flexShrink: 1, paddingHorizontal: GLYPH_ROOM }]}>{label}</Text>
    </Touch>
  );
};
