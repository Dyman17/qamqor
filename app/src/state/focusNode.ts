import { AccessibilityInfo, findNodeHandle, Platform } from 'react-native';

/** moves keyboard / screen-reader focus to a heading (web: DOM focus, native: the accessibility focus) */
export function focusNode(node: unknown): void {
  if (!node) return;
  if (Platform.OS === 'web') {
    const el = node as { setAttribute?: (k: string, v: string) => void; focus?: () => void };
    el.setAttribute?.('tabindex', '-1'); // a heading is not a tab stop, but it can take programmatic focus
    el.focus?.();
    return;
  }
  const tag = findNodeHandle(node as never);
  if (tag) AccessibilityInfo.setAccessibilityFocus(tag);
}
