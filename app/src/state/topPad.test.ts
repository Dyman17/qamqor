import test from 'node:test';
import assert from 'node:assert/strict';
import { noticeShown, topPadding } from './topPad.ts';

test('the notice bar is shown for a mode notice, a storage notice, or both; each alone is enough', () => {
  assert.equal(noticeShown(null, null), false);
  assert.equal(noticeShown('AUTO', null), true);
  assert.equal(noticeShown('MANUAL', null), true);
  assert.equal(noticeShown('FAILED', null), true);
  assert.equal(noticeShown(null, 'restartLogin'), true);
  assert.equal(noticeShown('MANUAL', 'oldMayReturn'), true, 'a storage notice does not hide the demo warning');
});

test('a screen adds the status-bar inset itself when there is no banner', () => {
  assert.equal(topPadding(24, false, 16), 40);
  assert.equal(topPadding(0, false, 16), 16);
});

test('with the banner the inset is not counted twice: the banner already pads by it', () => {
  assert.equal(topPadding(24, true, 16), 16);
  assert.equal(topPadding(48, true, 16), 16);
});

test('a negative or missing inset never pulls the content up', () => {
  assert.equal(topPadding(-5, false, 16), 16);
});
