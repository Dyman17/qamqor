// Pure arithmetic of the keyboard handling (tested without React Native).

/**
 * How far the bottom of a component is covered by the keyboard, in dp.
 * `bottom`: the component's bottom edge in window coordinates, measured NOW (so a window that already resized is respected and
 * nothing is offset twice). `windowH`: the window height measured while the keyboard was hidden. `kbHeight`: the keyboard height
 * the platform reports; `navInset`: the navigation-bar inset when the window is edge-to-edge and the reported height does not
 * include it (Android), 0 on iOS where the height already does.
 */
export function keyboardOverlap(a: { bottom: number; windowH: number; kbHeight: number; navInset: number }): number {
  if (!(a.kbHeight > 0) || !Number.isFinite(a.bottom) || !Number.isFinite(a.windowH)) return 0;
  const top = a.windowH - a.navInset - a.kbHeight;
  return Math.max(0, Math.round(a.bottom - top));
}

/**
 * Where to scroll so that a field stays visible. Returns null when the field (with `margin` below it) already is inside the
 * viewport; otherwise the offset that puts it `margin` below the top edge. With `toTop` (keyboard open) the field always goes to the top
 * edge, so the password and the submit button under an email field are inside the small visible area too. Never negative.
 */
export function revealOffset(a: { fieldY: number; fieldH: number; scrollY: number; viewportH: number; margin: number; /** keyboard open: put the field at the TOP so that what follows it (next field, submit) has the room that is left */ toTop?: boolean }): number | null {
  if (!(a.viewportH > 0)) return null;
  if (a.toTop) {
    const target = Math.max(0, Math.round(a.fieldY - a.margin));
    return Math.abs(target - a.scrollY) < 4 ? null : target;
  }
  const visible = a.fieldY - a.margin >= a.scrollY && a.fieldY + a.fieldH + a.margin <= a.scrollY + a.viewportH;
  if (visible) return null;
  return Math.max(0, Math.round(a.fieldY - a.margin));
}
