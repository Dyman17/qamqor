import React, { useEffect, useRef } from 'react';
import { Animated, Modal, Pressable, Text, View } from 'react-native';
import { useTheme } from '../theme/scale';
import { motion, useReducedMotion } from './motion';

/**
 * Dialog (system.md 4.6): radius 28, padding 24, title 22/28, text 14/20, the buttons at the bottom right (size 40, they wrap
 * under each other when the labels are long), at most 560 wide, a 32 % scrim. Back / Esc and a tap on the scrim close it
 * (`onClose`); the dialog is modal for a screen reader. One filled button at most, a confirmation of a deletion is filled danger.
 */
export const Dialog: React.FC<{
  visible: boolean;
  title: string;
  onClose: () => void;
  /** the body: a Text, or anything */
  children?: React.ReactNode;
  /** the buttons (Button with size="sm"), left to right */
  actions?: React.ReactNode;
  testID?: string;
}> = ({ visible, title, onClose, children, actions, testID }) => {
  const { colors, typography, radius, elevation } = useTheme();
  const reduced = useReducedMotion();
  const a = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!visible) return;
    a.setValue(0);
    Animated.timing(a, { toValue: 1, duration: reduced ? motion.reducedMs : motion.enterMs, easing: motion.enter, useNativeDriver: motion.native }).start();
  }, [visible, reduced, a]);
  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <Animated.View style={{ flex: 1, opacity: a }}>
        <Pressable accessible={false} importantForAccessibility="no" onPress={onClose} style={{ flex: 1, backgroundColor: colors.scrim, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
          <Animated.View
            testID={testID}
            // a tap inside must not reach the scrim
            onStartShouldSetResponder={() => true}
            accessibilityViewIsModal
            role="dialog"
            accessibilityLabel={title}
            style={{
              width: '100%',
              maxWidth: 560,
              rowGap: 16,
              padding: 24,
              borderRadius: radius.sheet,
              backgroundColor: colors.surface0,
              boxShadow: elevation.e3,
              transform: reduced ? [] : [{ scale: a.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1] }) }],
            }}
          >
            <Text accessibilityRole="header" style={typography.title1}>
              {title}
            </Text>
            {children}
            {actions ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', columnGap: 8, rowGap: 8, paddingTop: 8 }}>{actions}</View> : null}
          </Animated.View>
        </Pressable>
      </Animated.View>
    </Modal>
  );
};
