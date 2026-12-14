import { useMemo } from 'react';
import { useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { computeLayout, type Layout } from './layout';

/** The shell layout of the current window (rotation, split screen, resize). Insets are subtracted once, inside computeLayout. */
export function useLayout(): Layout {
  const { width, height } = useWindowDimensions();
  const { top, bottom, left, right } = useSafeAreaInsets();
  return useMemo(() => computeLayout({ width, height, insets: { top, bottom, left, right } }), [width, height, top, bottom, left, right]);
}
