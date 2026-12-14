// Camera maths without the map module: the padding of the first fit, so the herd is not hidden under the top bar, the sheet or the insets.
import type { MapInsets } from './types.ts';

export const FIT_MARGIN = 24;

export interface FitPadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export function fitPadding(insets: MapInsets, margin: number = FIT_MARGIN): FitPadding {
  const n = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0);
  return { top: n(insets.top) + margin, right: n(insets.right) + margin, bottom: n(insets.bottom) + margin, left: n(insets.left) + margin };
}

/** The first fit runs once per scope, when the first drawable data arrives, and never after the user has moved the map. */
export function shouldFit(state: { fittedScope: string | null; userMoved: boolean }, scope: string, hasData: boolean): boolean {
  if (!hasData) return false;
  if (state.fittedScope === scope) return false;
  return !state.userMoved;
}

export const MIN_ZOOM = 3;
export const MAX_ZOOM = 18;
export const clampZoom = (z: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
