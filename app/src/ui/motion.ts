import { useEffect, useState } from 'react';
import { AccessibilityInfo, Easing, Platform } from 'react-native';

/** the system setting "remove animations" / "reduce motion"; false until it is read */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((v) => alive && setReduced(v))
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  return reduced;
}

/** system.md section 7: enter 200 ms (0.05, 0.7, 0.1, 1), exit 150 ms (0.3, 0, 0.8, 0.15), on-screen move 300 ms (0.2, 0, 0.1) */
export const motion = {
  enterMs: 200,
  exitMs: 150,
  sheetMs: 300,
  reducedMs: 100,
  enter: Easing.bezier(0.05, 0.7, 0.1, 1),
  exit: Easing.bezier(0.3, 0, 0.8, 0.15),
  move: Easing.bezier(0.2, 0, 0, 1),
  /** only transform and opacity are animated, so the native driver is always possible (not on web) */
  native: Platform.OS !== 'web',
};
