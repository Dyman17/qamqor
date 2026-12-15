import React from 'react';
import { Text, View } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import { Check } from 'phosphor-react-native/lib/module/icons/Check';
import { useTheme } from '../theme/scale';
import { Touch } from './Touch';
import { Fill } from './Fill';
import { GLYPH_ROOM } from './Button';

/** Filter chip (system.md 4.3): 32 high, radius 8, a 48 touch zone through hitSlop. Selected = the container colour + a check mark, not colour alone. */
export const Chip: React.FC<{ label: string; selected?: boolean; onPress: () => void; testID?: string; accessibilityLabel?: string }> = ({ label, selected, onPress, testID, accessibilityLabel }) => {
  const { colors, typography, radius } = useTheme();
  return (
    <Touch
      radius={radius.sm}
      onPress={onPress}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected: !!selected }}
      {...({ 'aria-pressed': !!selected } as object)}
      hitSlop={{ top: 8, bottom: 8 }}
      style={{
        minHeight: 32,
        flexDirection: 'row',
        alignItems: 'center',
        // 1 dp border always: the box does not change size when selected (8 left with the check, 16 right, as the border is inside)
        borderWidth: 1,
        borderColor: selected ? colors.primaryContainer : colors.borderSubtle,
        backgroundColor: selected ? colors.primaryContainer : 'transparent',
        paddingLeft: selected ? 7 : 15,
        paddingRight: 15,
        paddingVertical: 3,
      }}
    >
      {selected ? (
        <View style={{ marginRight: 8 }}>
          <Check size={18} color={colors.onPrimaryContainer} weight="regular" />
        </View>
      ) : null}
      <Text style={[typography.labelL, { color: selected ? colors.onPrimaryContainer : colors.ink2, flexShrink: 1, paddingHorizontal: GLYPH_ROOM }]}>{label}</Text>
    </Touch>
  );
};

/** Segmented choice of one (the language): 40 high, selected = fill + check mark. A radio group for a screen reader. */
export const Segmented: React.FC<{
  options: ReadonlyArray<{ key: string; label: string; testID?: string }>;
  value: string;
  onChange: (key: string) => void;
  label: string;
  style?: StyleProp<ViewStyle>;
}> = ({ options, value, onChange, label, style }) => {
  const { colors, typography } = useTheme();
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={[{ flexDirection: 'row', borderWidth: 1, borderColor: colors.line, borderRadius: 20, overflow: 'hidden' }, style]}
    >
      {options.map((o, i) => {
        const on = o.key === value;
        return (
          <Touch
            key={o.key}
            onPress={() => onChange(o.key)}
            testID={o.testID}
            accessibilityRole="radio"
            accessibilityLabel={o.label}
            accessibilityState={{ checked: on, selected: on }}
            hitSlop={{ top: 4, bottom: 4 }}
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: 38,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              paddingVertical: 8,
              paddingHorizontal: 12,
              backgroundColor: on ? colors.primaryContainer : 'transparent',
              borderLeftWidth: i > 0 ? 1 : 0,
              borderLeftColor: colors.line,
            }}
          >
            {on ? (
              <View style={{ marginRight: 8 }}>
                <Check size={18} color={colors.onPrimaryContainer} weight="regular" />
              </View>
            ) : null}
            <Text style={[typography.labelL, { color: on ? colors.onPrimaryContainer : colors.ink, flexShrink: 1, paddingHorizontal: GLYPH_ROOM }]}>{o.label}</Text>
          </Touch>
        );
      })}
    </View>
  );
};

/** Checkbox box, 24, radius 4. Decorative: the row that holds it carries the role and the state. */
export const CheckboxMark: React.FC<{ checked: boolean; disabled?: boolean }> = ({ checked, disabled }) => {
  const { colors, radius } = useTheme();
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{
        width: 24,
        height: 24,
        borderRadius: radius.xs,
        alignItems: 'center',
        justifyContent: 'center',
        borderWidth: checked ? 0 : 2,
        borderColor: disabled ? colors.borderSubtle : colors.line,
      }}
    >
      <Fill color={checked ? (disabled ? colors.line : colors.primary) : null} radius={radius.xs} />
      {checked ? <Check size={18} color={colors.onPrimary} weight="bold" /> : null}
    </View>
  );
};

/** Radio circle, 24. */
export const RadioMark: React.FC<{ checked: boolean }> = ({ checked }) => {
  const { colors } = useTheme();
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{ width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: checked ? colors.primary : colors.line }}
    >
      {checked ? <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: colors.primary }} /> : null}
    </View>
  );
};

/** Switch, 52 x 32. */
export const SwitchMark: React.FC<{ on: boolean }> = ({ on }) => {
  const { colors } = useTheme();
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{
        width: 52,
        height: 32,
        borderRadius: 16,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: on ? 'flex-end' : 'flex-start',
        paddingHorizontal: on ? 4 : 8,
        borderWidth: on ? 0 : 2,
        borderColor: colors.line,
      }}
    >
      <Fill color={on ? colors.primary : null} radius={16} />
      <View style={{ width: on ? 24 : 16, height: on ? 24 : 16, borderRadius: 12, backgroundColor: on ? colors.onPrimary : colors.line }} />
    </View>
  );
};

/** A whole row you tap to choose: checkbox, radio or switch. The label is the name for a screen reader; the row is 56+ high. */
export const ChoiceRow: React.FC<{
  kind: 'check' | 'radio' | 'switch';
  checked: boolean;
  label: string;
  description?: string;
  onPress: () => void;
  disabled?: boolean;
  testID?: string;
}> = ({ kind, checked, label, description, onPress, disabled, testID }) => {
  const { colors, typography } = useTheme();
  const mark = kind === 'check' ? <CheckboxMark checked={checked} disabled={disabled} /> : kind === 'radio' ? <RadioMark checked={checked} /> : <SwitchMark on={checked} />;
  const text = (
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text style={[typography.body, { color: disabled ? colors.disabledText : colors.ink }]}>{label}</Text>
      {description ? <Text style={[typography.bodySm, { color: colors.ink2 }]}>{description}</Text> : null}
    </View>
  );
  return (
    <Touch
      onPress={onPress}
      disabled={disabled}
      testID={testID}
      accessibilityRole={kind === 'check' ? 'checkbox' : kind === 'radio' ? 'radio' : 'switch'}
      accessibilityLabel={description ? `${label}. ${description}` : label}
      accessibilityState={{ checked, disabled: !!disabled }}
      style={{ minHeight: 56, flexDirection: 'row', alignItems: 'center', paddingVertical: 8, paddingHorizontal: 16, columnGap: 16 }}
    >
      {kind === 'switch' ? (
        <>
          {text}
          {mark}
        </>
      ) : (
        <>
          {mark}
          {text}
        </>
      )}
    </Touch>
  );
};
