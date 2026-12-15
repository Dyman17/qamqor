import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseSheetState, nextSheetState, normalizeSheet, sheetMaxHeight } from './mapSheet.ts';

test('base state: collapsed row at low height, peek otherwise', () => {
  assert.equal(baseSheetState(true), 'collapsed');
  assert.equal(baseSheetState(false), 'peek');
});
test('heights: 56 collapsed, 252 peek, 80 % expanded', () => {
  assert.equal(sheetMaxHeight('collapsed', 280), 56);
  assert.equal(sheetMaxHeight('peek', 800), 252);
  assert.equal(sheetMaxHeight('peek', 200), 160, 'peek never exceeds 80 % of a tiny window');
  assert.equal(sheetMaxHeight('expanded', 280), 224);
  assert.equal(sheetMaxHeight('expanded', 900), 720);
});
test('the button goes base -> expanded -> base', () => {
  assert.equal(nextSheetState('collapsed', true), 'expanded');
  assert.equal(nextSheetState('expanded', true), 'collapsed');
  assert.equal(nextSheetState('peek', false), 'expanded');
  assert.equal(nextSheetState('expanded', false), 'peek');
});
test('rotation: a state that does not exist at the new height is replaced', () => {
  assert.equal(normalizeSheet('peek', true), 'collapsed');
  assert.equal(normalizeSheet('collapsed', false), 'peek');
  assert.equal(normalizeSheet('expanded', true), 'expanded');
});
