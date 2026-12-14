import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme/scale';
import { useSession } from './session';
import { demoBannerShown, topPadding } from './topPad';

/** Real status-bar inset plus a gap (corrected for the demo banner). Use for the top padding of every screen. */
export function useTopPad(gap?: number): number {
  const insets = useSafeAreaInsets();
  const { spacing } = useTheme();
  const { ready, dataMode } = useSession();
  return topPadding(insets.top, demoBannerShown(ready, dataMode), gap ?? spacing.lg);
}
