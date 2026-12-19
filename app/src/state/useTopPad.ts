import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme/scale';
import { useSession } from './session';
import { noticeShown, topPadding } from './topPad';
import { useClockWrong } from '../services/useClockWrong';

/** Real status-bar inset plus a gap (corrected for the demo banner). Use for the top padding of every screen. */
export function useTopPad(gap?: number): number {
  const insets = useSafeAreaInsets();
  const { spacing } = useTheme();
  const { banner, saveIssue } = useSession();
  const clockWrong = useClockWrong();
  return topPadding(insets.top, noticeShown(banner, saveIssue, clockWrong), gap ?? spacing.lg);
}
