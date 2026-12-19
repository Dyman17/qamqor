import test from 'node:test';
import assert from 'node:assert/strict';
import { isTopDialog, pushDialog, removeDialog } from './dialog-stack.ts';

test('only the topmost dialog is active; closing it hands control back', () => {
  const a = {}, b = {};
  pushDialog(a); pushDialog(b);
  assert.equal(isTopDialog(a), false);
  assert.equal(isTopDialog(b), true);
  removeDialog(b);
  assert.equal(isTopDialog(a), true);
  removeDialog(a);
  assert.equal(isTopDialog(a), false);
});
test('closing the lower dialog first leaves the upper one on top', () => {
  const a = {}, b = {};
  pushDialog(a); pushDialog(b);
  removeDialog(a);
  assert.equal(isTopDialog(b), true);
  removeDialog(b);
});
