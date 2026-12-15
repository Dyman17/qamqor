import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifySave, conflictPlan, createBody, newOperationId, openRingOf, parseCoord, patchBody, sameShape } from './save.ts';
import type { Pt } from './geometry.ts';

const SQ: Pt[] = [[51.6, 43.9], [51.61, 43.9], [51.61, 43.91], [51.6, 43.91]];
const poly = (pts: Pt[]) => ({ type: 'Polygon', coordinates: [[...pts, pts[0]]] });

test('operationId: a v4 UUID shape, different every time', () => {
  const a = newOperationId(), b = newOperationId();
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(a, b);
});

test('bodies: a new pen sends name, polygon and operationId; a PATCH sends ONLY polygon, editToken, operationId', () => {
  const c = createBody('  Северный ', SQ, 'op-1');
  assert.deepEqual(Object.keys(c).sort(), ['name', 'operationId', 'polygon']);
  assert.equal(c.name, 'Северный');
  assert.equal(c.polygon.coordinates[0].length, 5, 'a closed ring');
  const p = patchBody(SQ, 'tok', 'op-2');
  assert.deepEqual(Object.keys(p).sort(), ['editToken', 'operationId', 'polygon'], 'no animalIds, no name: the herd is not touched');
  assert.equal('editToken' in patchBody(SQ, null, 'op-3'), false, 'no token known: none is sent');
});

test('openRingOf and sameShape: the closing point is dropped, the grid is applied, order matters', () => {
  assert.deepEqual(openRingOf(poly(SQ)), SQ);
  assert.equal(openRingOf(null), null);
  assert.equal(openRingOf({ coordinates: [[[1, 2], [3, 4]]] }), null);
  assert.equal(sameShape(SQ, openRingOf(poly(SQ))), true);
  assert.equal(sameShape(SQ, [SQ[1], SQ[2], SQ[3], SQ[0]]), false);
  assert.equal(sameShape(null, SQ), false);
});

test('classifySave: every answer of the contract has its own meaning', () => {
  assert.deepEqual(classifySave(new TypeError('Network request failed')), { kind: 'network' });
  assert.deepEqual(classifySave(Object.assign(new Error('t'), { name: 'TimeoutError' })), { kind: 'noreply' });
  assert.deepEqual(classifySave({ status: 503, code: 'UNAVAILABLE' }), { kind: 'noreply' });
  assert.deepEqual(classifySave({ status: 409, code: 'CONFLICT', body: { reason: 'OPERATION_ID_REUSED' } }), { kind: 'opReused' });
  const cur = { id: 'p', editToken: 'new', polygon: poly(SQ) };
  assert.deepEqual(classifySave({ status: 409, code: 'CONFLICT', body: { reason: 'EDIT_CONFLICT', current: cur } }), { kind: 'conflict', current: cur });
  assert.deepEqual(classifySave({ status: 409, code: 'CONFLICT', body: {} }), { kind: 'other' }, 'a 409 of another kind is not guessed');
  assert.deepEqual(classifySave({ status: 400, code: 'VALIDATION' }), { kind: 'invalid' });
  assert.deepEqual(classifySave({ status: 403, code: 'FORBIDDEN_ROLE' }), { kind: 'forbidden' });
  assert.deepEqual(classifySave({ status: 404, code: 'NOT_FOUND' }), { kind: 'gone' });
  assert.deepEqual(classifySave({ status: 500, code: 'X' }), { kind: 'other' });
});

test('conflictPlan: the same shape (only the herd or the name changed) is a silent repeat with the new token; another shape shows the screen', () => {
  assert.deepEqual(conflictPlan(SQ, { editToken: 'n2', polygon: poly(SQ) }), { action: 'retry', editToken: 'n2' });
  const moved: Pt[] = [[51.6, 43.9], [51.61, 43.9], [51.62, 43.91], [51.6, 43.91]];
  assert.deepEqual(conflictPlan(SQ, { editToken: 'n2', polygon: poly(moved) }), { action: 'screen' });
  assert.deepEqual(conflictPlan(SQ, null), { action: 'screen' }, 'no current state to compare: never guess');
  assert.deepEqual(conflictPlan(SQ, { polygon: poly(SQ) }), { action: 'screen' }, 'no token to retry with');
  assert.deepEqual(conflictPlan(null, { editToken: 'n2', polygon: poly(SQ) }), { action: 'screen' });
});

test('parseCoord: decimal with a point or a comma, a minus, spaces; letters and empty are BAD_COORDINATE; the range is checked per axis', () => {
  assert.deepEqual(parseCoord('43.90412', 'lat'), { ok: true, value: 43.90412 });
  assert.deepEqual(parseCoord(' 51,61873 ', 'lng'), { ok: true, value: 51.61873 });
  assert.deepEqual(parseCoord('−12.5', 'lat'), { ok: true, value: -12.5 });
  for (const bad of ['', 'abc', '43.9.1', '4 3,9,1', '--1', '1e5', '.', '43.']) {
    const r = parseCoord(bad, 'lat');
    if (bad === '43.') assert.equal(r.ok, true);
    else assert.deepEqual(r, { ok: false, code: 'BAD_COORDINATE' }, bad);
  }
  assert.deepEqual(parseCoord('91', 'lat'), { ok: false, code: 'OUT_OF_RANGE' });
  assert.deepEqual(parseCoord('91', 'lng'), { ok: true, value: 91 });
  assert.deepEqual(parseCoord('-181', 'lng'), { ok: false, code: 'OUT_OF_RANGE' });
});
