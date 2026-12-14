// Herd list / animal detail: what a tap, a resize and a load mean. Pure: node --test runs the code the screens use.
// Two panes (W >= 840 and H >= 480): the list stays, the detail is the right pane. One pane: the open animal is the stack screen.

export type RowTap = 'toggle' | 'select' | 'openStack';
/** a tap on a list row */
export const rowTap = (twoPane: boolean, selecting: boolean): RowTap => (selecting ? 'toggle' : twoPane ? 'select' : 'openStack');

/** the window changed: two panes -> one with an animal open and the list in front: open it as the stack screen (back goes to the list).
 *  Nothing is opened when the list is not the focused screen or a multi-selection is running. */
export function leavingTwoPane(prevTwo: boolean, nowTwo: boolean, selectedId: string | null, listFocused: boolean, selecting: boolean): boolean {
  return prevTwo && !nowTwo && !!selectedId && listFocused && !selecting;
}

/** one pane -> two with the stack profile open (it was opened from the herd list): it becomes the right pane and the stack closes */
export const enteringTwoPane = (twoPane: boolean, openedFromHerd: boolean, focused: boolean): boolean => twoPane && openedFromHerd && focused;

export type DetailKind = 'selection' | 'animal' | 'gone' | 'empty';
/** what the right pane shows. A multi-selection replaces the detail; no selection is an instruction, never a random animal. */
export function detailKind(selecting: boolean, selectedId: string | null, gone: boolean): DetailKind {
  if (selecting) return 'selection';
  if (selectedId) return 'animal';
  return gone ? 'gone' : 'empty';
}

/** the selected animal is no longer in a successfully loaded list */
export const animalGone = (selectedId: string | null, list: { id: string }[] | null): boolean => !!selectedId && list !== null && !list.some((a) => a.id === selectedId);
