import test from 'node:test';
import assert from 'node:assert/strict';
import { acquireInert, releaseInert } from './inert-refs.ts';

test('closing dialogs out of order keeps the page inert until the last one closes', () => {
  const root = { inert: false };
  assert.equal(acquireInert(root), true); // dialog A
  assert.equal(acquireInert(root), true); // dialog B on top
  releaseInert(root); // A closes first
  assert.equal(root.inert, true);
  releaseInert(root); // B closes
  assert.equal(root.inert, false);
});
test('an element that was inert already is not touched', () => {
  const el = { inert: true };
  assert.equal(acquireInert(el), false);
  releaseInert(el);
  assert.equal(el.inert, true);
});
test('releasing twice is harmless', () => {
  const el = { inert: false };
  acquireInert(el);
  releaseInert(el);
  releaseInert(el);
  assert.equal(el.inert, false);
});
