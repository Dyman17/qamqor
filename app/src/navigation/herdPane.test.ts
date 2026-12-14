import assert from 'node:assert/strict';
import { test } from 'node:test';
import { animalGone, detailKind, enteringTwoPane, leavingTwoPane, rowTap, paneAnimalId } from './herdPane.ts';

test('a row tap: toggles in a multi-selection, selects in two panes, opens the stack in one pane', () => {
  assert.equal(rowTap(true, true), 'toggle');
  assert.equal(rowTap(false, true), 'toggle');
  assert.equal(rowTap(true, false), 'select');
  assert.equal(rowTap(false, false), 'openStack');
});
test('840 -> 839 with an animal selected opens it as the stack screen', () => {
  assert.equal(leavingTwoPane(true, false, 'a1', true, false), true);
  assert.equal(leavingTwoPane(true, false, null, true, false), false, 'no selection: nothing to open');
  assert.equal(leavingTwoPane(true, false, 'a1', false, false), false, 'the list is not in front');
  assert.equal(leavingTwoPane(true, false, 'a1', true, true), false, 'a multi-selection is running');
  assert.equal(leavingTwoPane(false, false, 'a1', true, false), false);
  assert.equal(leavingTwoPane(true, true, 'a1', true, false), false);
});
test('839 -> 840 with the herd-opened profile in front turns it into the right pane', () => {
  assert.equal(enteringTwoPane(true, true, true), true);
  assert.equal(enteringTwoPane(true, false, true), false, 'a profile opened from the map stays a stack screen');
  assert.equal(enteringTwoPane(false, true, true), false);
  assert.equal(enteringTwoPane(true, true, false), false);
});
test('the right pane: selection summary, animal, gone message, instruction', () => {
  assert.equal(detailKind(true, 'a1', false), 'selection');
  assert.equal(detailKind(false, 'a1', false), 'animal');
  assert.equal(detailKind(false, null, true), 'gone');
  assert.equal(detailKind(false, null, false), 'empty');
});
test('gone only after a successful load that does not contain the animal', () => {
  assert.equal(animalGone('a1', null), false);
  assert.equal(animalGone('a1', []), true);
  assert.equal(animalGone('a1', [{ id: 'a1' }]), false);
  assert.equal(animalGone(null, []), false);
});
test('two panes with nothing chosen show the first row; the choice wins and stops the following', () => {
  assert.equal(paneAnimalId(true, false, null, false, 'bota'), 'bota');
  assert.equal(paneAnimalId(true, false, null, false, 'other'), 'other', 'follows the first row while nothing is chosen');
  assert.equal(paneAnimalId(true, false, 'akbota', false, 'bota'), 'akbota', 'a chosen animal is never replaced');
  assert.equal(paneAnimalId(true, false, null, false, null), null, 'empty list: nothing to show');
});
test('no default animal on one pane, during a multi-selection, or after the chosen one vanished', () => {
  assert.equal(paneAnimalId(false, false, null, false, 'bota'), null);
  assert.equal(paneAnimalId(true, true, null, false, 'bota'), null);
  assert.equal(paneAnimalId(true, false, null, true, 'bota'), null);
  assert.equal(detailKind(false, paneAnimalId(true, false, null, true, 'bota'), true), 'gone');
});
