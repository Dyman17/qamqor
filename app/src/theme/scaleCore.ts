/**
 * Window scale core. Pure functions, no react-native import, so it can be unit-tested with `node --test`.
 *
 * Design v5 does not shrink the phone any more (system.md section 3): s is always 1, a 360 wide phone has the same 16 dp
 * margins and 56 dp buttons as a 393 one. The sz/fs/lh/slop functions stay because screens still call them; with s = 1 they
 * are the identity (fs keeps the 11 floor). `compact` and `tablet` are only flags now.
 *
 *   fs(n) = max(11, n)
 *   slop(n) = max(0, (48 - n) / 2)   hitSlop per side so the touch zone is >= 48
 */
export const TABLET_WIDTH = 768;
export const COMPACT_WIDTH = 337.5;
export const MIN_FONT = 11;
/** real dp: the minimum touch target (brief A3: 48, not 44) */
export const MIN_TOUCH = 48;

/** real dp: the minimum for a primary field action (steer, send, save), at every phone scale */
export const MIN_PRIMARY = 56;

/** lifts the control sizes to their real minimums: the touch-sized ones are >= 48, the main button >= 56 (a 40 dp small button
 *  keeps its 40: its touch zone is 48 through hitSlop) */
export function liftSizes<T extends Record<string, number>>(sizes: T): T {
  const out: Record<string, number> = { ...sizes };
  for (const k of ['touch', 'fab', 'btnCompact']) if (k in out) out[k] = Math.max(MIN_TOUCH, out[k]);
  if ('btn' in out) out.btn = Math.max(MIN_PRIMARY, out.btn);
  return out as T;
}

export type Rounder = (n: number) => number;

export interface Scale {
  /** window width in dp */
  w: number;
  /** scale factor: always 1 */
  s: number;
  /** limit mode (w < 337.5) */
  compact: boolean;
  /** tablet layout (w >= 768) */
  tablet: boolean;
  /** hairlines are always 1 real px (never StyleSheet.hairlineWidth) */
  hairline: 1;
  /** scale a size in design px (spacing, radius, control size, icon) */
  sz: (n: number) => number;
  /** scaled font size with the 11 px floor */
  fs: (n: number) => number;
  /** scaled line height, rounded to the nearest physical pixel */
  lh: (n: number) => number;
  /** hitSlop amount per side for a control of design size n */
  slop: (n: number) => number;
  /** ready-made hitSlop object for a control of design size n */
  hit: (n: number) => { top: number; bottom: number; left: number; right: number };
}

export function makeScaleWith(w: number, round: Rounder): Scale {
  const tablet = w >= TABLET_WIDTH;
  const s = 1;
  const slop = (n: number) => Math.max(0, (MIN_TOUCH - n * s) / 2);
  return {
    w,
    s,
    compact: !tablet && w < COMPACT_WIDTH,
    tablet,
    hairline: 1,
    sz: (n) => n * s,
    fs: (n) => Math.max(MIN_FONT, n * s),
    lh: (n) => round(n * s),
    slop,
    hit: (n) => {
      const p = slop(n);
      return { top: p, bottom: p, left: p, right: p };
    },
  };
}
