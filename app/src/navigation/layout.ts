// Window -> shell layout, one pure function (brief A3 "Горизонт", docs/plans/android-app-v2.md).
// No React Native import: node --test runs it, AppNavigator / AdaptiveBar / the two-pane screens (4b) read it.
//
// W and H are the WINDOW size in dp minus the system insets of that axis, once (left+right, top+bottom). A demo banner takes
// its own height in the flow and the keyboard shrinks the form, neither changes the navigation. The scale thresholds in
// theme/scaleCore.ts (337.5, 768) are NOT navigation thresholds.

export const RAIL_FROM = 600; // W >= 600: left rail, below: bottom bar
export const TWO_PANE_FROM = 840; // W >= 840 (and not low): list + detail
export const WIDE_FROM = 1200; // W >= 1200: the map editor tools move to a 400 column
export const PANE_LIST = 400; // the list pane of the two-pane layout
export const PANE_LINE = 1; // the hairline between the panes
export const LOW_HEIGHT = 480; // H < 480: one work area, scrolling rail, collapsed map sheet

// design v5 (system.md 4.5): a flat white bar 64 high (+ the system inset) with a hairline on top; a white rail 96 wide with a hairline on its right
export const BAR = { height: 64 } as const;
export const RAIL = { width: 96, total: 96, cellHeight: 64, icon: 24, label: 12 } as const;
/** content column limits on tablets (dp) */
export const COLUMN = { list: 640, form: 480, button: 320 } as const;
export const SHEET = { peek: 204, collapsedRow: 56, maxFraction: 0.8, maxWidth: 480 } as const;

export interface Insets {
  top: number;
  bottom: number;
  left: number;
  right: number;
}
export type NavKind = 'bar' | 'rail';
export type PaneMode = 'single' | 'two';
export type EditorTools = 'right400' | 'right320' | 'right240' | 'bottom';

export interface Layout {
  /** usable window, insets already subtracted */
  w: number;
  h: number;
  navKind: NavKind;
  paneMode: PaneMode;
  /** H < 480: the exception */
  lowHeight: boolean;
  nav: {
    kind: NavKind;
    /** bar: its own height; rail: 0 (the rail is as tall as the window) */
    barHeight: number;
    /** rail: the width it takes from the window; bar: 0 */
    railTotal: number;
    railScrolls: boolean;
  };
  /** width of the work area next to the rail */
  workWidth: number;
  /** two-pane geometry; null in single mode (4b must not render empty panes) */
  panes: { listWidth: number; gap: number; detailWidth: number } | null;
  /** list/form/button limits inside the work area */
  column: { list: number; form: number; button: number };
  /** map bottom sheet: collapsed to a row at low height */
  sheet: { collapsed: boolean; peek: number; collapsedRow: number; maxHeight: number; maxWidth: number };
  editorTools: EditorTools;
}

const nonNeg = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);

/** THE usable width: window width minus the left and right insets. The theme (scale, compact, tablet type) and the layout
 *  (bar or rail) both read it, so they never disagree. The rail is NOT subtracted: it is part of the layout, not of the window. */
export const usableWidth = (width: number, insets?: Partial<Pick<Insets, 'left' | 'right'>>): number =>
  nonNeg(width - nonNeg(insets?.left ?? 0) - nonNeg(insets?.right ?? 0));

export function computeLayout(input: { width: number; height: number; insets?: Partial<Insets> }): Layout {
  const i = input.insets ?? {};
  const w = usableWidth(input.width, i);
  const h = nonNeg(input.height - nonNeg(i.top ?? 0) - nonNeg(i.bottom ?? 0));
  const rail = w >= RAIL_FROM;
  const lowHeight = h < LOW_HEIGHT;
  const two = w >= TWO_PANE_FROM && !lowHeight;
  const railTotal = rail ? RAIL.total : 0;
  const workWidth = w - railTotal;

  let panes: Layout['panes'] = null;
  if (two) {
    // list 400, then a 1 dp line, then the detail (its content is limited to 640 by the screens): 840 -> 343, 1280 -> 783
    panes = { listWidth: PANE_LIST, gap: PANE_LINE, detailWidth: workWidth - PANE_LIST - PANE_LINE };
  }

  const editorTools: EditorTools = rail && lowHeight ? 'right240' : w >= TWO_PANE_FROM ? (w >= WIDE_FROM ? 'right400' : 'right320') : 'bottom';

  return {
    w,
    h,
    navKind: rail ? 'rail' : 'bar',
    paneMode: two ? 'two' : 'single',
    lowHeight,
    nav: {
      kind: rail ? 'rail' : 'bar',
      barHeight: rail ? 0 : BAR.height,
      railTotal,
      railScrolls: rail && lowHeight,
    },
    workWidth,
    panes,
    column: { ...COLUMN },
    sheet: {
      collapsed: lowHeight,
      peek: SHEET.peek,
      collapsedRow: SHEET.collapsedRow,
      maxHeight: Math.round(h * SHEET.maxFraction),
      maxWidth: SHEET.maxWidth,
    },
    editorTools,
  };
}

/** style fragment that limits a content column on wide windows and never stretches it */
export const columnStyle = (kind: keyof typeof COLUMN) => ({ width: '100%' as const, maxWidth: COLUMN[kind], alignSelf: 'center' as const });

/** every tappable cell of the shell is at least this big, in real dp (brief: 48, not scaled) */
export const TOUCH_MIN = 48;
export const BAR_CELL = { minWidth: TOUCH_MIN, minHeight: TOUCH_MIN } as const;
export const RAIL_CELL = { minWidth: RAIL.width, minHeight: RAIL.cellHeight } as const;

/** what a screen reader says for a tab with a badge: the exact count (the circle may show 99+, the announcement never does) */
export const tabAnnouncement = (label: string, count: number | null): string => (count && count > 0 ? `${label}, ${count}` : label);

/** badge text: the real count, capped for the small circle */
export const badgeText = (n: number): string => (n > 99 ? '99+' : String(n));

/** main action buttons: up to 320 dp once the window is a tablet-class one (W >= 600), full width on phones */
export const mainButtonStyle = (w: number) => (w >= RAIL_FROM ? { width: '100%' as const, maxWidth: COLUMN.button, alignSelf: 'center' as const } : {});
