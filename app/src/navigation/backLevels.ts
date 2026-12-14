// Android system back: a screen with inner levels closes one level before it leaves. Pure decisions; screens apply them.
// 'leave' means "not handled here": the default back (previous screen / exit) runs.

export type SteerBack = 'blocked' | 'toStep1' | 'toStep2' | 'leave';
/** step: 1 who, 2 where, 3 review, 'result'. While a request is running back does nothing (the screen's own back button agrees). */
export function steerBack(step: 1 | 2 | 3 | 'result', busy: boolean): SteerBack {
  if (busy) return 'blocked';
  if (step === 3) return 'toStep2';
  if (step === 2) return 'toStep1';
  return 'leave';
}

export type HerdBack = 'stopSelecting' | 'closeDetail' | 'leave';
/** multi-selection first, then the open detail pane, then leave */
export const herdBack = (selecting: boolean, paneOpen = false): HerdBack => (selecting ? 'stopSelecting' : paneOpen ? 'closeDetail' : 'leave');

export type MapBack = 'clearSelection' | 'collapseSheet' | 'leave';
export const mapBack = (selectedId: string | null, sheetExpanded: boolean): MapBack => (selectedId ? 'clearSelection' : sheetExpanded ? 'collapseSheet' : 'leave');

export type ListBack = 'closeForm' | 'closeDetail' | 'leave';
/** alerts and devices with a right pane: an open form first, then the open detail, then leave */
export const listBack = (formOpen: boolean, paneOpen: boolean): ListBack => (formOpen ? 'closeForm' : paneOpen ? 'closeDetail' : 'leave');
