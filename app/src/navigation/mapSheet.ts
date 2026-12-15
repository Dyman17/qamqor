// The map bottom sheet: three states, pure (brief A3 "Горизонт").
//   collapsed: a 56 dp row (low windows, H < 480)      peek: up to 252 dp (normal windows)      expanded: up to 80 % of the height
// Expanding is a labelled button with an expanded state; the same button goes back.
import { LOW_HEIGHT, SHEET } from './layout.ts';

export type SheetState = 'collapsed' | 'peek' | 'expanded';

export const baseSheetState = (low: boolean): SheetState => (low ? 'collapsed' : 'peek');

/** after a rotation or a resize the stored state may not exist any more: collapsed is a low-window state, peek a normal one */
export function normalizeSheet(s: SheetState, low: boolean): SheetState {
  if (s === 'expanded') return 'expanded';
  return baseSheetState(low);
}

/** the button: from the base state to expanded, from expanded back */
export const nextSheetState = (s: SheetState, low: boolean): SheetState => (normalizeSheet(s, low) === 'expanded' ? baseSheetState(low) : 'expanded');

export function sheetMaxHeight(s: SheetState, windowH: number): number {
  const cap = Math.floor(windowH * SHEET.maxFraction);
  if (s === 'collapsed') return SHEET.collapsedRow;
  if (s === 'peek') return Math.min(SHEET.peek, cap);
  return cap;
}

export const isLowHeight = (windowH: number) => windowH < LOW_HEIGHT;
