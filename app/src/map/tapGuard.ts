// A press on a link over a map counts as a tap only when the finger stayed put: a pan that starts on the attribution chip must not open the browser.
// No React here: node --test runs this code.
export interface Pt { x: number; y: number }
/** the most the finger may travel between down and up for the press to be a tap, in dp */
export const TAP_SLOP_DP = 10;
export const isStillTap = (down: Pt | null, up: Pt | null, slop = TAP_SLOP_DP): boolean =>
  !!down && !!up && Math.hypot(up.x - down.x, up.y - down.y) <= slop;
