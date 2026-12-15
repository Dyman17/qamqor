import React, { forwardRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import type { PressableProps, StyleProp, ViewStyle } from 'react-native';
import { useTheme } from '../theme/scale';
import { stateLayer } from '../theme/tokens';
import { Fill } from './Fill';

/** colour of the state layer: on-surface over light surfaces, white over a filled one, primary over an outlined one */
export type Layer = 'dark' | 'light' | 'primary';
const LAYER_RGB: Record<Layer, string> = { dark: '25, 28, 26', light: '255, 255, 255', primary: '0, 96, 46' };

export interface TouchProps extends Omit<PressableProps, 'style' | 'children'> {
  /** corner radius of the touchable: the layer and the focus ring follow it */
  radius?: number;
  layer?: Layer;
  style?: StyleProp<ViewStyle>;
  children?: React.ReactNode;
}

/**
 * The one touchable of design v5 (system.md section 4): pressed = a 12 % layer at once, no scale and no ripple; hover (mouse,
 * tablet, web) = 8 %; focus (keyboard, D-pad) = a 3 dp ring of the ink colour with a 2 dp gap, on every background.
 */
export const Touch = forwardRef<View, TouchProps>(({ radius = 0, layer = 'dark', style, children, onHoverIn, onHoverOut, onFocus, onBlur, disabled, ...rest }, ref) => {
  const { colors } = useTheme();
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  // the background is drawn by a mounted Fill (see Fill.tsx): a colour set on an update of a transparent view can lose its corners on Android
  const { backgroundColor, ...flat } = StyleSheet.flatten(style) ?? {};
  return (
    <Pressable
      ref={ref}
      disabled={disabled}
      android_ripple={undefined}
      onHoverIn={(e) => {
        setHover(true);
        onHoverIn?.(e);
      }}
      onHoverOut={(e) => {
        setHover(false);
        onHoverOut?.(e);
      }}
      onFocus={(e) => {
        setFocus(true);
        onFocus?.(e);
      }}
      onBlur={(e) => {
        setFocus(false);
        onBlur?.(e);
      }}
      style={[
        flat,
        { borderRadius: radius },
        focus ? { outlineWidth: 3, outlineStyle: 'solid', outlineColor: colors.focusOuter, outlineOffset: 2 } : null,
      ]}
      {...rest}
    >
      {({ pressed }) => (
        <>
          <Fill color={typeof backgroundColor === 'string' ? backgroundColor : null} radius={radius} />
          {children}
          {!disabled && (pressed || hover) ? (
            <View
              pointerEvents="none"
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                borderRadius: radius,
                backgroundColor: `rgba(${LAYER_RGB[layer]}, ${pressed ? stateLayer.pressed : stateLayer.hover})`,
              }}
            />
          ) : null}
        </>
      )}
    </Pressable>
  );
});
Touch.displayName = 'Touch';
