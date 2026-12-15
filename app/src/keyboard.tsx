// One shared keyboard handling for every form (no dependency).
//
// Why: on Android with an edge-to-edge window (targetSdk 35+) the window is NOT resized for the keyboard, so a plain
// KeyboardAvoidingView (behavior undefined there) does nothing and the keyboard covers the fields. React Native reports the
// keyboard height with keyboardDidShow (ReactRootView: IME inset minus the system-bar inset). The shell measures where its own
// bottom edge IS right now and pads only what the keyboard really covers, so a window that does resize (older Android, other
// modes) is not offset a second time. The tab bar is outside the shells, so it never moves.
import React, { createContext, forwardRef, useCallback, useContext, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Keyboard, Platform, ScrollView, TextInput, View, useWindowDimensions } from 'react-native';
import type { ScrollViewProps, StyleProp, TextInputProps, ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { keyboardOverlap, revealOffset } from './keyboardMath';

/** keyboard height in dp, 0 when hidden */
export function useKeyboardHeight(): number {
  const [h, setH] = useState(0);
  useEffect(() => {
    const ios = Platform.OS === 'ios';
    const show = Keyboard.addListener(ios ? 'keyboardWillChangeFrame' : 'keyboardDidShow', (e) => setH(Math.max(0, Math.round(e.endCoordinates?.height ?? 0))));
    const hide = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => setH(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return h;
}

interface ShellCtx {
  keyboardHeight: number;
}
const ShellContext = createContext<ShellCtx>({ keyboardHeight: 0 });

/** Wraps a screen or pane. Its content ends above the keyboard; nothing outside it moves. */
export const KeyboardShell: React.FC<{ style?: StyleProp<ViewStyle>; children: React.ReactNode }> = ({ style, children }) => {
  const kb = useKeyboardHeight();
  const insets = useSafeAreaInsets();
  const { height: winH } = useWindowDimensions();
  const ref = useRef<View>(null);
  const baseH = useRef(winH);
  if (kb === 0) baseH.current = winH; // the height of the window while no keyboard is shown
  const [bottom, setBottom] = useState<number | null>(null);
  const measure = useCallback(() => {
    ref.current?.measureInWindow((_x, y, _w, h) => setBottom(y + h));
  }, []);
  // the window may resize a moment after the keyboard event: measure again when it has settled, so a stale edge is never used
  useEffect(() => {
    measure();
    if (kb <= 0) return;
    const ids = [120, 400].map((ms) => setTimeout(measure, ms));
    return () => ids.forEach(clearTimeout);
  }, [kb, winH, measure]);
  // The navigation-bar inset as it was while no keyboard was shown (while the IME is up the system may report another value).
  // Measured on the SDK 56 / API 36 emulators (CI smoke dumps, edge-to-edge window): the keyboard height RN reports is smaller than the
  // real IME by TWICE the navigation-bar inset, so a button placed with one inset was still that inset (33 px on a phone, 12 px on a
  // tablet) under the keyboard: phone shell bottom 1048, keyboard top 814, bar bottom 847 = window 1170 - reported height 323.
  // Two insets are therefore taken off the window; a window that already resized is not offset twice (the edge is measured, not assumed).
  const baseInset = useRef(insets.bottom);
  if (kb === 0) baseInset.current = insets.bottom;
  const navInset = Platform.OS === 'ios' ? 0 : 2 * Math.max(insets.bottom, baseInset.current);
  const overlap = kb > 0 && bottom !== null ? keyboardOverlap({ bottom, windowH: baseH.current, kbHeight: kb, navInset }) : 0;
  return (
    <ShellContext.Provider value={{ keyboardHeight: kb }}>
      <View ref={ref} collapsable={false} onLayout={measure} style={[{ flex: 1 }, style]}>
        <View style={{ flex: 1, paddingBottom: overlap }}>{children}</View>
      </View>
    </ShellContext.Provider>
  );
};

interface RevealCtx {
  reveal: (input: TextInput | null) => void;
}
const RevealContext = createContext<RevealCtx | null>(null);

/** ScrollView that keeps the focused field inside the viewport, also after the keyboard opens or the screen rotates. */
export const FormScroll = forwardRef<ScrollView, ScrollViewProps>(({ children, onScroll, onLayout, contentContainerStyle, ...rest }, fwd) => {
  const ref = useRef<ScrollView>(null);
  useImperativeHandle(fwd, () => ref.current as ScrollView);
  const pos = useRef({ y: 0, h: 0 });
  const { keyboardHeight } = useContext(ShellContext);
  const kbOpen = useRef(false);
  kbOpen.current = keyboardHeight > 0;
  const { width, height } = useWindowDimensions();

  const reveal = useCallback((input: TextInput | null) => {
    const node = input as unknown as { measureLayout?: (rel: unknown, ok: (x: number, y: number, w: number, h: number) => void, fail: () => void) => void } | null;
    const inner = (ref.current as unknown as { getInnerViewRef?: () => unknown } | null)?.getInnerViewRef?.();
    if (!node?.measureLayout || !inner) return;
    node.measureLayout(inner, (_x, y, _w, h) => {
      const to = revealOffset({ fieldY: y, fieldH: h, scrollY: pos.current.y, viewportH: pos.current.h, margin: 24, toTop: kbOpen.current });
      if (to !== null) ref.current?.scrollTo({ y: to, animated: true });
    }, () => {});
  }, []);

  // keyboard opened, closed or the screen rotated while a field has focus: bring it back into view
  useEffect(() => {
    if (keyboardHeight <= 0) return;
    const id = setTimeout(() => reveal(TextInput.State.currentlyFocusedInput?.() as unknown as TextInput | null), 80);
    return () => clearTimeout(id);
  }, [keyboardHeight, width, height, reveal]);

  return (
    <RevealContext.Provider value={{ reveal }}>
      <ScrollView
        ref={ref}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
        scrollEventThrottle={32}
        onScroll={(e) => {
          pos.current.y = e.nativeEvent.contentOffset.y;
          onScroll?.(e);
        }}
        onLayout={(e) => {
          pos.current.h = e.nativeEvent.layout.height;
          onLayout?.(e);
        }}
        contentContainerStyle={contentContainerStyle}
        {...rest}
      >
        {children}
      </ScrollView>
    </RevealContext.Provider>
  );
});
FormScroll.displayName = 'FormScroll';

/** TextInput that asks the enclosing FormScroll to keep it visible when it gets focus. */
export const FormInput = forwardRef<TextInput, TextInputProps>(({ onFocus, ...rest }, fwd) => {
  const inner = useRef<TextInput>(null);
  useImperativeHandle(fwd, () => inner.current as TextInput);
  const ctx = useContext(RevealContext);
  return (
    <TextInput
      ref={inner}
      {...rest}
      onFocus={(e) => {
        onFocus?.(e);
        setTimeout(() => ctx?.reveal(inner.current), 120);
      }}
    />
  );
});
FormInput.displayName = 'FormInput';
