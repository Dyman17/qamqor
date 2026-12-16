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

/**
 * The camera (centre and zoom) that shows `bounds` ([west, south, east, north]) in a map of `box` dp whose insets are kept clear, with `margin` dp around.
 * Used as the INITIAL camera of a remounted map (the plain no-background style), so there is no first camera to override and no move to wait for.
 * The native map's contentInset moves the camera centre to the middle of the free area, so the centre is the middle of the bounds.
 */
export function boundsCamera(
  bounds: readonly [number, number, number, number] | null,
  box: { w: number; h: number },
  inset: { top: number; right: number; bottom: number; left: number },
  margin: number = FIT_MARGIN,
  maxZoom = 16,
): { center: [number, number]; zoom: number } | null {
  if (!bounds || !(box.w > 0) || !(box.h > 0)) return null;
  const [w, s, e, n] = bounds;
  if (![w, s, e, n].every(Number.isFinite)) return null;
  const mercY = (lat: number) => {
    const r = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
    return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2;
  };
  const dx = Math.max(1e-9, (e - w) / 360);
  const dy = Math.max(1e-9, mercY(s) - mercY(n));
  const free = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0);
  const aw = box.w - free(inset.left) - free(inset.right) - 2 * margin;
  const ah = box.h - free(inset.top) - free(inset.bottom) - 2 * margin;
  if (!(aw > 0) || !(ah > 0)) return null;
  const zoom = Math.min(maxZoom, Math.max(MIN_ZOOM, Math.log2(Math.min(aw / (dx * 512), ah / (dy * 512)))));
  return { center: [(w + e) / 2, (s + n) / 2], zoom };
}
