import React, { forwardRef, useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import type { StyleProp, TextInputProps, ViewStyle } from 'react-native';
import { MagnifyingGlass } from 'phosphor-react-native/lib/module/icons/MagnifyingGlass';
import { WarningCircle } from 'phosphor-react-native/lib/module/icons/WarningCircle';
import { useTheme } from '../theme/scale';
import { FormInput } from '../keyboard';

export interface FieldProps extends TextInputProps {
  /** always visible above the field (14/20, 500); also the name for a screen reader unless accessibilityLabel is given */
  label: string;
  /** the error in words: the box turns red (2 dp), an icon and the text appear under the box */
  error?: string | null;
  /** a hint under the box (e.g. "8 digits") */
  help?: string;
  /** a counter at the right under the box (e.g. "4/8") */
  counter?: string;
  /** at the right inside the box (an icon button: show the password) */
  trailing?: React.ReactNode;
  boxStyle?: StyleProp<ViewStyle>;
}

/**
 * Text field of design v5 (system.md 4.2): the label is over the field, never inside it; box 56, radius 8, outline 1 dp, 2 dp
 * primary in focus and 2 dp danger with an icon and words for an error. Disabled (editable = false): the dim surface.
 */
export const Field = forwardRef<TextInput, FieldProps>(({ label, error, help, counter, trailing, boxStyle, onFocus, onBlur, editable, accessibilityLabel, style, ...rest }, ref) => {
  const { colors, typography, radius } = useTheme();
  const [focus, setFocus] = useState(false);
  const off = editable === false;
  const bw = error || focus ? 2 : 1;
  const border = error ? colors.danger : focus ? colors.primary : off ? colors.borderSubtle : colors.line;
  return (
    <View style={{ rowGap: 8 }}>
      <Text style={[typography.labelL, { color: colors.ink }]}>{label}</Text>
      <View
        style={[
          {
            minHeight: 56,
            flexDirection: 'row',
            alignItems: 'center',
            borderRadius: radius.sm,
            borderWidth: bw,
            borderColor: border,
            backgroundColor: off ? colors.surface1 : colors.surface0,
            paddingLeft: 16 - bw,
            paddingRight: trailing ? 4 : 16 - bw,
          },
          boxStyle,
        ]}
      >
        <FormInput
          ref={ref}
          editable={editable}
          accessibilityLabel={accessibilityLabel ?? label}
          placeholderTextColor={colors.ink2}
          underlineColorAndroid="transparent"
          selectionColor={colors.primary}
          cursorColor={colors.primary}
          onFocus={(e) => {
            setFocus(true);
            onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocus(false);
            onBlur?.(e);
          }}
          style={[
            typography.body,
            { flex: 1, minWidth: 0, paddingVertical: 14, paddingHorizontal: 0, color: off ? colors.offline : colors.ink, textAlignVertical: 'center', outlineStyle: 'none' } as object,
            style,
          ]}
          {...rest}
        />
        {trailing}
      </View>
      {error || help || counter ? (
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', columnGap: 16 }}>
          <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'flex-start', columnGap: 4 }}>
            {error ? (
              <View style={{ marginTop: 2 }}>
                <WarningCircle size={16} color={colors.danger} weight="fill" />
              </View>
            ) : null}
            <Text accessibilityLiveRegion={error ? 'polite' : undefined} style={[typography.bodySm, { flexShrink: 1, color: error ? colors.danger : colors.ink2 }]}>
              {error ?? help}
            </Text>
          </View>
          {counter ? <Text style={[typography.bodySm, typography.tabular, { color: colors.ink2 }]}>{counter}</Text> : null}
        </View>
      ) : null}
    </View>
  );
});
Field.displayName = 'Field';

/** Search field: a 56 high full-radius bar on the dim surface, no outline (system.md 4.1). */
export const SearchField = forwardRef<TextInput, TextInputProps>(({ style, ...rest }, ref) => {
  const { colors, typography, radius } = useTheme();
  return (
    <View
      style={{
        minHeight: 56,
        flexDirection: 'row',
        alignItems: 'center',
        columnGap: 16,
        paddingHorizontal: 16,
        borderRadius: radius.btn,
        backgroundColor: colors.surface1,
      }}
    >
      <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <MagnifyingGlass size={24} color={colors.ink2} weight="regular" />
      </View>
      <FormInput
        ref={ref}
        placeholderTextColor={colors.ink2}
        underlineColorAndroid="transparent"
        selectionColor={colors.primary}
        cursorColor={colors.primary}
        style={[typography.body, { flex: 1, minWidth: 0, paddingVertical: 16, paddingHorizontal: 0, color: colors.ink, textAlignVertical: 'center', outlineStyle: 'none' } as object, style]}
        {...rest}
      />
    </View>
  );
});
SearchField.displayName = 'SearchField';
