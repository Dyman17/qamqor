import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keyboardOverlap, revealOffset } from './keyboardMath.ts';

test('overlap: edge-to-edge window that did not resize', () => {
  // tablet 1280x800, nav bar 24, keyboard 320: the keyboard top is at 456; a form reaching the window bottom is covered by 344
  assert.equal(keyboardOverlap({ bottom: 800, windowH: 800, kbHeight: 320, navInset: 24 }), 344);
});
test('overlap: a window that already resized is not offset twice', () => {
  assert.equal(keyboardOverlap({ bottom: 456, windowH: 800, kbHeight: 320, navInset: 24 }), 0);
});
test('overlap: a component above the keyboard, and no keyboard', () => {
  assert.equal(keyboardOverlap({ bottom: 300, windowH: 800, kbHeight: 320, navInset: 24 }), 0);
  assert.equal(keyboardOverlap({ bottom: 800, windowH: 800, kbHeight: 0, navInset: 24 }), 0);
});
test('overlap: a component whose bottom is above the screen bottom (tab bar below it) is covered only as much as it reaches', () => {
  assert.equal(keyboardOverlap({ bottom: 740, windowH: 800, kbHeight: 320, navInset: 24 }), 284);
});
test('overlap: junk input gives 0', () => {
  assert.equal(keyboardOverlap({ bottom: NaN, windowH: 800, kbHeight: 320, navInset: 0 }), 0);
});
test('reveal: visible field needs no scroll, hidden one scrolls, never negative', () => {
  assert.equal(revealOffset({ fieldY: 200, fieldH: 48, scrollY: 0, viewportH: 400, margin: 24 }), null);
  assert.equal(revealOffset({ fieldY: 500, fieldH: 48, scrollY: 0, viewportH: 400, margin: 24 }), 476);
  assert.equal(revealOffset({ fieldY: 10, fieldH: 48, scrollY: 100, viewportH: 400, margin: 24 }), 0);
  assert.equal(revealOffset({ fieldY: 10, fieldH: 48, scrollY: 0, viewportH: 0, margin: 24 }), null);
});
test('reveal with the keyboard open: the field goes to the top so what follows it fits', () => {
  assert.equal(revealOffset({ fieldY: 250, fieldH: 48, scrollY: 0, viewportH: 370, margin: 24, toTop: true }), 226);
  assert.equal(revealOffset({ fieldY: 250, fieldH: 48, scrollY: 226, viewportH: 370, margin: 24, toTop: true }), null);
});

test('overlap: the phone smoke dump (edge-to-edge, reported height 2 insets short): the bar ends at the keyboard top', () => {
  // dp at 1.5: shell bottom 1048 px = 698.7, window 780, true keyboard top 814 px = 542.7, reported height 193, nav inset 22 (taken twice)
  const o = keyboardOverlap({ bottom: 1048 / 1.5, windowH: 780, kbHeight: 193, navInset: 44 });
  assert.ok(Math.abs(698.7 - o - 542.7) <= 1, `bar bottom ${698.7 - o}`);
});
