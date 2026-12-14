import test from 'node:test';
import assert from 'node:assert/strict';
import { demoBannerShown, topPadding } from './topPad.ts';

test('the banner is shown only for a ready session in a demo mode', () => {
  assert.equal(demoBannerShown(true, null), false);
  assert.equal(demoBannerShown(true, 'AUTO'), true);
  assert.equal(demoBannerShown(true, 'MANUAL'), true);
  assert.equal(demoBannerShown(true, 'FAILED'), true);
  assert.equal(demoBannerShown(false, 'NOSAVE'), true); // a session notice is shown before a farm is chosen too
  assert.equal(demoBannerShown(false, null), false);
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
