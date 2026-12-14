/**
 * Fence editor state machine: pure TypeScript, no React Native. Every operation takes a state and returns
 * `{ ok: true, state }` or `{ ok: false, code, state }` (the state is unchanged on refusal). Codes, not sentences.
 *
 * - `points` is an OPEN ring of [lng, lat] snapped to the E7 grid; the saved polygon closes it.
 * - Edge i runs from point i to point (i + 1) % n; edge n-1 is the closing edge (last -> first).
 * - Undo/redo covers every change. A new change clears redo. Selection and a drag in flight are not history.
 * - A drag is one history step, written when it is released; a cancelled touch puts the point back, no entry.
 * - A fence with more points than the collar holds (65..500, drawn before) is shown whole and is read-only.
 */
import {
  COLLAR_MAX_VERTICES, MIN_VERTICES, snapPoint, toPolygon, validateOpenRing,
  type Pt, type Problem,
} from './geometry.ts';

export type EditRefusal =
  | 'READ_ONLY'
  | 'MAX_POINTS'
  | 'BAD_INDEX'
  | 'BAD_COORDINATE'
  | 'NO_SELECTION'
  | 'MIN_POINTS_EXISTING'
  | 'DRAG_IN_PROGRESS'
  | 'NO_DRAG'
  | 'NOTHING_TO_UNDO'
  | 'NOTHING_TO_REDO';

export interface EditorState {
  points: Pt[];
  /** Fence that already exists on the server (may never drop below a triangle). A new one may go back to empty. */
  existing: boolean;
  /** More points than the collar holds: view only. */
  readOnly: boolean;
  selected: number | null;
  drag: { index: number; before: Pt[] } | null;
  past: Pt[][];
  future: Pt[][];
}

export type EditResult = { ok: true; state: EditorState } | { ok: false; code: EditRefusal; state: EditorState };

const copy = (pts: ReadonlyArray<Pt>): Pt[] => pts.map((p) => [p[0], p[1]] as Pt);
const refuse = (state: EditorState, code: EditRefusal): EditResult => ({ ok: false, code, state });
const done = (state: EditorState): EditResult => ({ ok: true, state });
const validCoord = (p: Pt) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;

/** Start editing. `open` is the existing fence's open ring, or empty for a new one. */
export function createEditor(open: ReadonlyArray<Pt> = [], existing = false): EditorState {
  const points = copy(open).map(snapPoint);
  return { points, existing, readOnly: points.length > COLLAR_MAX_VERTICES, selected: null, drag: null, past: [], future: [] };
}

function commit(state: EditorState, points: Pt[], selected: number | null): EditResult {
  return done({ ...state, points, selected, drag: null, past: [...state.past, state.points], future: [] });
}

function guard(state: EditorState): EditRefusal | null {
  if (state.readOnly) return 'READ_ONLY';
  if (state.drag) return 'DRAG_IN_PROGRESS';
  return null;
}

/** Selecting is not an edit: no history. */
export function select(state: EditorState, index: number | null): EditResult {
  if (index !== null && !(Number.isInteger(index) && index >= 0 && index < state.points.length)) return refuse(state, 'BAD_INDEX');
  return done({ ...state, selected: index });
}

/** Add a point at the end of the ring. The 65th is refused and the 64 stay. */
export function addPoint(state: EditorState, at: Pt): EditResult {
  const g = guard(state); if (g) return refuse(state, g);
  if (!validCoord(at)) return refuse(state, 'BAD_COORDINATE');
  if (state.points.length >= COLLAR_MAX_VERTICES) return refuse(state, 'MAX_POINTS');
  return commit(state, [...state.points, snapPoint(at)], state.points.length);
}

/** Insert a point after edge `edge` (edge n-1 = the closing edge, so the point goes to the end). */
export function insertOnEdge(state: EditorState, edge: number, at: Pt): EditResult {
  const g = guard(state); if (g) return refuse(state, g);
  const n = state.points.length;
  if (!Number.isInteger(edge) || edge < 0 || edge >= n || n < 2) return refuse(state, 'BAD_INDEX');
  if (!validCoord(at)) return refuse(state, 'BAD_COORDINATE');
  if (n >= COLLAR_MAX_VERTICES) return refuse(state, 'MAX_POINTS');
  const next = copy(state.points);
  next.splice(edge + 1, 0, snapPoint(at));
  return commit(state, next, edge + 1);
}

/** Delete the selected point. An existing fence cannot drop below a triangle; a new one can go down to empty. */
export function deleteSelected(state: EditorState): EditResult {
  const g = guard(state); if (g) return refuse(state, g);
  const i = state.selected;
  if (i === null || i < 0 || i >= state.points.length) return refuse(state, 'NO_SELECTION');
  if (state.existing && state.points.length <= MIN_VERTICES) return refuse(state, 'MIN_POINTS_EXISTING');
  const next = copy(state.points);
  next.splice(i, 1);
  return commit(state, next, null);
}

/** Touch down on point `index`: live moves follow, nothing is written to history yet. */
export function beginDrag(state: EditorState, index: number): EditResult {
  if (state.readOnly) return refuse(state, 'READ_ONLY');
  if (state.drag) return refuse(state, 'DRAG_IN_PROGRESS');
  if (!Number.isInteger(index) || index < 0 || index >= state.points.length) return refuse(state, 'BAD_INDEX');
  return done({ ...state, selected: index, drag: { index, before: copy(state.points) } });
}

export function dragTo(state: EditorState, at: Pt): EditResult {
  if (!state.drag) return refuse(state, 'NO_DRAG');
  if (!validCoord(at)) return refuse(state, 'BAD_COORDINATE');
  const next = copy(state.points);
  next[state.drag.index] = snapPoint(at);
  return done({ ...state, points: next });
}

/** Release: one history step, or none when the point ended where it started. */
export function endDrag(state: EditorState): EditResult {
  const d = state.drag;
  if (!d) return refuse(state, 'NO_DRAG');
  const moved = d.before.some((p, i) => p[0] !== state.points[i][0] || p[1] !== state.points[i][1]);
  if (!moved) return done({ ...state, drag: null });
  return done({ ...state, drag: null, past: [...state.past, d.before], future: [] });
}

/** Cancelled touch: the point goes back, no history entry, redo untouched. */
export function cancelDrag(state: EditorState): EditResult {
  const d = state.drag;
  if (!d) return refuse(state, 'NO_DRAG');
  return done({ ...state, points: d.before, drag: null });
}

function fixSelection(sel: number | null, n: number): number | null {
  return sel !== null && sel < n ? sel : null;
}

export function undo(state: EditorState): EditResult {
  if (state.drag) return refuse(state, 'DRAG_IN_PROGRESS');
  if (!state.past.length) return refuse(state, 'NOTHING_TO_UNDO');
  const prev = state.past[state.past.length - 1];
  return done({ ...state, points: prev, selected: fixSelection(state.selected, prev.length), past: state.past.slice(0, -1), future: [...state.future, state.points] });
}

export function redo(state: EditorState): EditResult {
  if (state.drag) return refuse(state, 'DRAG_IN_PROGRESS');
  if (!state.future.length) return refuse(state, 'NOTHING_TO_REDO');
  const next = state.future[state.future.length - 1];
  return done({ ...state, points: next, selected: fixSelection(state.selected, next.length), past: [...state.past, state.points], future: state.future.slice(0, -1) });
}

export const canUndo = (s: EditorState) => !s.drag && s.past.length > 0;
export const canRedo = (s: EditorState) => !s.drag && s.future.length > 0;

/** Problems of the ring as drawn now (collar rules). Problems carry point/edge indexes (0-based). */
export function problems(state: EditorState): Problem[] {
  return validateOpenRing(state.points, 'collar');
}

/** Ready-to-send polygon, or the problems that block saving. A read-only (65..500) fence is never saved. */
export function finish(state: EditorState):
  | { ok: true; polygon: ReturnType<typeof toPolygon> }
  | { ok: false; problems: Problem[]; readOnly: boolean } {
  if (state.readOnly) return { ok: false, problems: validateOpenRing(state.points, 'server'), readOnly: true };
  const p = problems(state);
  if (p.length) return { ok: false, problems: p, readOnly: false };
  return { ok: true, polygon: toPolygon(state.points) };
}
