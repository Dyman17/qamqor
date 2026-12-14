import assert from 'node:assert/strict';
import { test } from 'node:test';
import { herdBack, listBack, mapBack, steerBack } from './backLevels.ts';

test('steering: back goes one step, leaves from step 1 and the result, does nothing while sending', () => {
  assert.equal(steerBack(3, false), 'toStep2');
  assert.equal(steerBack(2, false), 'toStep1');
  assert.equal(steerBack(1, false), 'leave');
  assert.equal(steerBack('result', false), 'leave');
  assert.equal(steerBack(3, true), 'blocked');
  assert.equal(steerBack(1, true), 'blocked');
});
test('herd: back ends the multi-selection first', () => {
  assert.equal(herdBack(true), 'stopSelecting');
  assert.equal(herdBack(false), 'leave');
  assert.equal(herdBack(false, true), 'closeDetail', 'two panes: back closes the detail first');
  assert.equal(herdBack(true, true), 'stopSelecting');
});
test('map: selection first, then an expanded sheet, then leave', () => {
  assert.equal(mapBack('a1', true), 'clearSelection');
  assert.equal(mapBack(null, true), 'collapseSheet');
  assert.equal(mapBack(null, false), 'leave');
});

test('lists with a right pane: form, then detail, then leave', () => {
  assert.equal(listBack(true, true), 'closeForm');
  assert.equal(listBack(false, true), 'closeDetail');
  assert.equal(listBack(false, false), 'leave');
});
