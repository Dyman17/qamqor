import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addPoint, beginDrag, cancelDrag, canRedo, canUndo, createEditor, deleteSelected, dragTo, endDrag, finish,
  insertOnEdge, problems, redo, select, undo, type EditorState, type EditResult,
} from './editor.ts';
import { snapPoint, type Pt } from './geometry.ts';

const SQUARE: Pt[] = [[51.15, 43.65], [51.151, 43.65], [51.151, 43.651], [51.15, 43.651]];
function ok(r: EditResult): EditorState {
  assert.ok(r.ok, `expected ok, got ${r.ok ? '' : r.code}`);
  return r.state;
}
function code(r: EditResult): string {
  assert.ok(!r.ok, 'expected a refusal');
  return r.code;
}
function circle(n: number): Pt[] {
  return Array.from({ length: n }, (_, i) => snapPoint([51.15 + 0.002 * Math.cos((2 * Math.PI * i) / n), 43.65 + 0.002 * Math.sin((2 * Math.PI * i) / n)]));
}

test('new editor: empty, nothing to undo, drawing grows point by point and selects the new point', () => {
  let s = createEditor();
  assert.deepEqual(s.points, []);
  assert.equal(canUndo(s), false);
  s = ok(addPoint(s, [51.15, 43.65]));
  s = ok(addPoint(s, [51.151, 43.65]));
  assert.equal(s.points.length, 2);
  assert.equal(s.selected, 1);
  assert.equal(s.past.length, 2);
});

test('limits: the 64th point is accepted, the 65th is refused and the 64 stay (add and insert)', () => {
  let s = createEditor(circle(63), true);
  s = ok(addPoint(s, [51.1501, 43.6501]));
  assert.equal(s.points.length, 64);
  const before = s;
  const r = addPoint(s, [51.1502, 43.6502]);
  assert.equal(code(r), 'MAX_POINTS');
  assert.equal(r.state, before, 'state is returned unchanged');
  assert.equal(code(insertOnEdge(s, 0, [51.1502, 43.6502])), 'MAX_POINTS');
  assert.equal(s.points.length, 64);
});
test('limits: a fence of 65..500 points opens read-only and shows all points; every edit is refused', () => {
  for (const n of [65, 500]) {
    const s = createEditor(circle(n), true);
    assert.equal(s.readOnly, true);
    assert.equal(s.points.length, n, 'shown whole, nothing is dropped');
    assert.equal(code(addPoint(s, [51.15, 43.65])), 'READ_ONLY');
    assert.equal(code(insertOnEdge(s, 0, [51.15, 43.65])), 'READ_ONLY');
    assert.equal(code(beginDrag(s, 0)), 'READ_ONLY');
    assert.equal(code(deleteSelected(ok(select(s, 0)))), 'READ_ONLY');
    const f = finish(s);
    assert.ok(!f.ok && f.readOnly);
  }
  assert.equal(createEditor(circle(64), true).readOnly, false);
});

test('insert: a point after edge i lands at i+1; on the closing edge it goes to the end', () => {
  const s0 = createEditor(SQUARE, true);
  const a = ok(insertOnEdge(s0, 1, [51.1512, 43.6505]));
  assert.deepEqual(a.points[2], [51.1512, 43.6505]);
  assert.equal(a.points.length, 5);
  assert.equal(a.selected, 2);
  const last = ok(insertOnEdge(s0, 3, [51.1495, 43.6505]));
  assert.equal(last.points.length, 5);
  assert.deepEqual(last.points[4], [51.1495, 43.6505]);
  assert.deepEqual(last.points.slice(0, 4), s0.points);
  assert.equal(last.selected, 4);
});
test('insert: a bad edge index or coordinate is refused', () => {
  const s = createEditor(SQUARE, true);
  assert.equal(code(insertOnEdge(s, 4, [51, 43])), 'BAD_INDEX');
  assert.equal(code(insertOnEdge(s, -1, [51, 43])), 'BAD_INDEX');
  assert.equal(code(insertOnEdge(s, 1.5, [51, 43])), 'BAD_INDEX');
  assert.equal(code(insertOnEdge(s, 0, [NaN, 43])), 'BAD_COORDINATE');
  assert.equal(code(addPoint(s, [200, 0])), 'BAD_COORDINATE');
});

test('delete: only the selected point; no selection is refused', () => {
  let s = createEditor(circle(5), true);
  assert.equal(code(deleteSelected(s)), 'NO_SELECTION');
  s = ok(select(s, 2));
  const removed = s.points[2];
  s = ok(deleteSelected(s));
  assert.equal(s.points.length, 4);
  assert.ok(!s.points.some((p) => p[0] === removed[0] && p[1] === removed[1]));
  assert.equal(s.selected, null);
});
test('delete: an existing triangle cannot lose a point; a new fence can shrink to empty', () => {
  let ex = ok(select(createEditor(circle(3), true), 0));
  assert.equal(code(deleteSelected(ex)), 'MIN_POINTS_EXISTING');
  assert.equal(ex.points.length, 3);
  let nw = createEditor(circle(3), false);
  for (let i = 0; i < 3; i++) nw = ok(deleteSelected(ok(select(nw, 0))));
  assert.deepEqual(nw.points, []);
  assert.equal(undo(nw).ok, true);
});

test('select: only valid indexes; selecting is not history', () => {
  const s = createEditor(SQUARE, true);
  assert.equal(code(select(s, 4)), 'BAD_INDEX');
  const t = ok(select(s, 3));
  assert.equal(t.selected, 3);
  assert.equal(t.past.length, 0);
  assert.equal(ok(select(t, null)).selected, null);
});

test('undo/redo: every operation is a step; undo then redo restores exactly', () => {
  let s = createEditor(SQUARE, true);
  const s0 = s.points;
  s = ok(insertOnEdge(s, 0, [51.1505, 43.6498]));
  const s1 = s.points;
  s = ok(select(s, 1));
  s = ok(deleteSelected(s));
  const s2 = s.points;
  s = ok(undo(s));
  assert.deepEqual(s.points, s1);
  s = ok(undo(s));
  assert.deepEqual(s.points, s0);
  assert.equal(code(undo(s)), 'NOTHING_TO_UNDO');
  s = ok(redo(s));
  s = ok(redo(s));
  assert.deepEqual(s.points, s2);
  assert.equal(code(redo(s)), 'NOTHING_TO_REDO');
});
test('undo/redo: a new edit clears redo', () => {
  let s = createEditor(SQUARE, true);
  s = ok(addPoint(s, [51.1505, 43.6512]));
  s = ok(undo(s));
  assert.equal(canRedo(s), true);
  s = ok(addPoint(s, [51.1506, 43.6513]));
  assert.equal(canRedo(s), false);
  assert.equal(s.future.length, 0);
});
test('undo: the selection never points past the end', () => {
  let s = createEditor(SQUARE, true);
  s = ok(addPoint(s, [51.1505, 43.6512]));
  assert.equal(s.selected, 4);
  s = ok(undo(s));
  assert.equal(s.selected, null);
});
test('undo/redo do not share arrays with the live ring (later edits never rewrite history)', () => {
  let s = createEditor(SQUARE, true);
  s = ok(addPoint(s, [51.1505, 43.6512]));
  const snapshot = JSON.stringify(s.past[0]);
  s = ok(beginDrag(s, 0));
  s = ok(dragTo(s, [51.2, 43.7]));
  s = ok(endDrag(s));
  assert.equal(JSON.stringify(s.past[0]), snapshot);
});

test('drag: moving is live, release writes exactly one history step, undo returns the point', () => {
  let s = createEditor(SQUARE, true);
  s = ok(beginDrag(s, 2));
  assert.equal(s.selected, 2);
  s = ok(dragTo(s, [51.1511, 43.6511]));
  s = ok(dragTo(s, [51.1512, 43.6512]));
  s = ok(dragTo(s, [51.1513, 43.6513]));
  assert.equal(s.past.length, 0, 'nothing in history while the finger is down');
  assert.deepEqual(s.points[2], [51.1513, 43.6513]);
  s = ok(endDrag(s));
  assert.equal(s.past.length, 1);
  assert.equal(s.drag, null);
  s = ok(undo(s));
  assert.deepEqual(s.points, createEditor(SQUARE, true).points);
});
test('drag: cancelled touch returns the point, leaves no history entry and keeps redo', () => {
  let s = createEditor(SQUARE, true);
  s = ok(addPoint(s, [51.1505, 43.6512]));
  s = ok(undo(s));
  const redoBefore = s.future.length;
  const pointsBefore = s.points;
  s = ok(beginDrag(s, 1));
  s = ok(dragTo(s, [51.3, 43.9]));
  s = ok(cancelDrag(s));
  assert.deepEqual(s.points, pointsBefore);
  assert.equal(s.past.length, 0);
  assert.equal(s.future.length, redoBefore);
  assert.equal(s.drag, null);
});
test('drag: a release at the start position writes no history', () => {
  let s = createEditor(SQUARE, true);
  s = ok(beginDrag(s, 0));
  s = ok(dragTo(s, [51.2, 43.7]));
  s = ok(dragTo(s, SQUARE[0]));
  s = ok(endDrag(s));
  assert.equal(s.past.length, 0);
});
test('drag: a drag clears redo only when it actually moved the point', () => {
  let s = createEditor(SQUARE, true);
  s = ok(addPoint(s, [51.1505, 43.6512]));
  s = ok(undo(s));
  s = ok(beginDrag(s, 0));
  s = ok(endDrag(s));
  assert.equal(s.future.length, 1);
  s = ok(beginDrag(s, 0));
  s = ok(dragTo(s, [51.2, 43.7]));
  s = ok(endDrag(s));
  assert.equal(s.future.length, 0);
});
test('drag: other edits and undo are refused while a finger is down; dragTo/endDrag/cancel without drag are refused', () => {
  let s = createEditor(SQUARE, true);
  assert.equal(code(dragTo(s, [51, 43])), 'NO_DRAG');
  assert.equal(code(endDrag(s)), 'NO_DRAG');
  assert.equal(code(cancelDrag(s)), 'NO_DRAG');
  s = ok(beginDrag(s, 0));
  assert.equal(code(addPoint(s, [51, 43])), 'DRAG_IN_PROGRESS');
  assert.equal(code(insertOnEdge(s, 0, [51, 43])), 'DRAG_IN_PROGRESS');
  assert.equal(code(deleteSelected(s)), 'DRAG_IN_PROGRESS');
  assert.equal(code(undo(s)), 'DRAG_IN_PROGRESS');
  assert.equal(code(beginDrag(s, 1)), 'DRAG_IN_PROGRESS');
  assert.equal(canUndo(s), false);
  assert.equal(code(beginDrag(createEditor(SQUARE, true), 9)), 'BAD_INDEX');
});
test('drag: dragged coordinates are snapped to the E7 grid and junk is refused', () => {
  let s = ok(beginDrag(createEditor(SQUARE, true), 0));
  s = ok(dragTo(s, [51.123456749, 43.6]));
  assert.deepEqual(s.points[0], [51.1234567, 43.6]);
  assert.equal(code(dragTo(s, [NaN, 1])), 'BAD_COORDINATE');
});

test('problems/finish: a valid fence yields a closed counter-clockwise polygon; a bow-tie reports the edges', () => {
  const f = finish(createEditor(SQUARE, true));
  assert.ok(f.ok);
  if (f.ok) {
    assert.equal(f.polygon.coordinates[0].length, 5);
    assert.deepEqual(f.polygon.coordinates[0][0], f.polygon.coordinates[0][4]);
  }
  let s = createEditor([[51.15, 43.65], [51.151, 43.651], [51.151, 43.65], [51.15, 43.651]], false);
  const g = finish(s);
  assert.ok(!g.ok && !g.readOnly);
  assert.ok(problems(s).some((p) => p.code === 'SELF_INTERSECTION' && p.edges?.join() === '0,2'));
});
test('problems/finish: an in-progress fence with 2 points cannot be saved; dragging into a crossing is reported live', () => {
  const s = ok(addPoint(ok(addPoint(createEditor(), [51.15, 43.65])), [51.151, 43.65]));
  assert.deepEqual(problems(s).map((p) => p.code), ['TOO_FEW_POINTS']);
  let e = ok(beginDrag(createEditor(SQUARE, true), 0));
  e = ok(dragTo(e, [51.1515, 43.6505]));
  assert.ok(problems(e).some((p) => p.code === 'SELF_INTERSECTION'));
});
test('input is copied: editing never mutates the array passed to createEditor', () => {
  const src = SQUARE.map((p) => [...p] as Pt);
  let s = createEditor(src, true);
  s = ok(beginDrag(s, 0));
  s = ok(dragTo(s, [51.2, 43.7]));
  s = ok(endDrag(s));
  assert.deepEqual(src, SQUARE);
});
