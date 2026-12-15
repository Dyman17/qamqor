import { Platform, useWindowDimensions } from 'react-native';

/** The system font scale. On Android it is the window's. On web (which is only the dev/CI picture harness, never shipped) a page can
 *  set `window.__QAMQOR_FONT_SCALE__` before the app starts, so the large-font layout can be photographed (the browser reports 1). */
export function useFontScale(): number {
  const { fontScale } = useWindowDimensions();
  if (Platform.OS === 'web') {
    const forced = (globalThis as { __QAMQOR_FONT_SCALE__?: unknown }).__QAMQOR_FONT_SCALE__;
    if (typeof forced === 'number' && forced > 0) return forced;
  }
  return fontScale;
}
