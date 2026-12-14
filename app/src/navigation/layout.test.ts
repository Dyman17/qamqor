import test from 'node:test';
import assert from 'node:assert/strict';
import { computeLayout, BAR, RAIL, COLUMN } from './layout.ts';

const L = (width: number, height = 900, insets = {}) => computeLayout({ width, height, insets });

test('navigation: bar below 600, rail from 600 (both sides of the line)', () => {
  assert.equal(L(599.5).navKind, 'bar');
  assert.equal(L(599).navKind, 'bar');
  assert.equal(L(600).navKind, 'rail');
  assert.equal(L(601).navKind, 'rail');
  assert.equal(L(320, 568).nav.railTotal, 0);
  assert.equal(L(600).nav.railTotal, 128);
  assert.equal(RAIL.margin * 2 + RAIL.width, RAIL.total);
});

test('floating bar: 68 high, 12 above the bottom, sides 4 below 337.5 and 12 from it', () => {
  const lo = L(337.4, 700).nav;
  assert.deepEqual([lo.barHeight, lo.barBottomGap, lo.barSideGap], [68, 12, 4]);
  assert.equal(L(337.5, 700).nav.barSideGap, 12);
  assert.equal(L(320, 568).nav.barSideGap, 4);
  assert.equal(L(375, 812).nav.barSideGap, 12);
  assert.equal(L(599, 900).nav.barSideGap, 12);
  assert.equal(BAR.height, 68);
  // the rail has no bar numbers
  assert.deepEqual([L(600).nav.barHeight, L(600).nav.barSideGap], [0, 0]);
});

test('panes: single below 840, two from 840 (320 + 16), wider list from 1200 (400 + 24)', () => {
  assert.equal(L(839).paneMode, 'single');
  assert.equal(L(839).panes, null);
  assert.deepEqual(L(840).panes, { listWidth: 320, gap: 16, detailWidth: 376 }); // W-464, the minimum
  assert.equal(L(840).paneMode, 'two');
  assert.deepEqual(L(1199).panes, { listWidth: 320, gap: 16, detailWidth: 1199 - 464 });
  assert.deepEqual(L(1200).panes, { listWidth: 400, gap: 24, detailWidth: 1200 - 552 });
  assert.equal(L(1366, 1024).panes!.detailWidth, 814);
  assert.equal(L(768, 1024).paneMode, 'single'); // 768x1024 keeps one column, the map sheet
  assert.equal(L(1024, 768).paneMode, 'two');
  assert.equal(L(1024, 1366).paneMode, 'two');
});

test('the detail pane never drops below 376 where panes exist', () => {
  for (let w = 840; w <= 2000; w += 7) assert.ok(L(w).panes!.detailWidth >= 376, String(w));
});

test('600..839 is one column next to the rail', () => {
  for (const w of [600, 768, 839]) {
    const l = L(w);
    assert.equal(l.navKind, 'rail');
    assert.equal(l.panes, null);
    assert.equal(l.workWidth, w - 128);
  }
});

test('low height (H < 480): one work area even at W >= 840, rail scrolls, sheet collapsed', () => {
  assert.equal(L(900, 479).lowHeight, true);
  assert.equal(L(900, 480).lowHeight, false);
  const low = L(900, 420);
  assert.equal(low.paneMode, 'single');
  assert.equal(low.panes, null);
  assert.equal(low.nav.railScrolls, true);
  assert.equal(low.sheet.collapsed, true);
  assert.equal(low.sheet.collapsedRow, 56);
  assert.equal(low.sheet.maxHeight, 336); // 80 % of 420
  assert.equal(L(900, 480).paneMode, 'two');
  assert.equal(L(900, 480).nav.railScrolls, false);
  // a phone in portrait is never low and has no rail to scroll
  assert.equal(L(375, 812).nav.railScrolls, false);
  // a phone in landscape (W >= 600, H < 480) gets the scrolling rail
  assert.deepEqual([L(640, 360).navKind, L(640, 360).nav.railScrolls], ['rail', true]);
});

test('insets are subtracted once, per axis, before every threshold', () => {
  const l = computeLayout({ width: 640, height: 400, insets: { left: 24, right: 24, top: 20, bottom: 20 } });
  assert.equal(l.w, 592);
  assert.equal(l.h, 360);
  assert.equal(l.navKind, 'bar'); // 592 < 600
  assert.equal(computeLayout({ width: 640, height: 400, insets: { left: 20, right: 20 } }).navKind, 'rail'); // exactly 600
  assert.equal(computeLayout({ width: 640, height: 400, insets: { left: 20, right: 21 } }).navKind, 'bar');
  assert.equal(computeLayout({ width: 900, height: 500, insets: { top: 21 } }).lowHeight, true); // 479
  assert.equal(computeLayout({ width: 900, height: 500, insets: { top: 20 } }).lowHeight, false); // 480
  // top/bottom never touch the width, left/right never the height
  const only = computeLayout({ width: 700, height: 700, insets: { top: 50, bottom: 50 } });
  assert.deepEqual([only.w, only.h], [700, 600]);
  // calling again with the already-reduced size and no insets gives the same layout (no hidden second subtraction)
  assert.deepEqual(computeLayout({ width: l.w, height: l.h }), l);
});

test('nonsense input does not throw or go negative', () => {
  const l = computeLayout({ width: -5, height: NaN, insets: { left: 100 } });
  assert.ok(l.w >= 0 && l.h >= 0);
  assert.equal(l.navKind, 'bar');
});

test('editor tools: right 320/400 from 840, right 240 at low height from 600, else below', () => {
  assert.equal(L(599).editorTools, 'bottom');
  assert.equal(L(700).editorTools, 'bottom');
  assert.equal(L(839).editorTools, 'bottom');
  assert.equal(L(840).editorTools, 'right320');
  assert.equal(L(1200).editorTools, 'right400');
  assert.equal(L(700, 400).editorTools, 'right240');
  assert.equal(L(900, 400).editorTools, 'right240');
  assert.equal(L(500, 400).editorTools, 'bottom');
});

test('column limits: list 640, form 480, main button 320', () => {
  assert.deepEqual(L(768).column, { list: 640, form: 480, button: 320 });
  assert.deepEqual(COLUMN, { list: 640, form: 480, button: 320 });
});

test('portrait 768: the work area (768-128 = 640) holds a full 640 list', () => {
  assert.equal(L(768, 1024).workWidth, 640);
});

import { BAR_CELL, RAIL_CELL, TOUCH_MIN, badgeText } from './layout.ts';

test('every shell cell is at least 48 real dp', () => {
  assert.equal(TOUCH_MIN, 48);
  assert.ok(BAR.height >= TOUCH_MIN);
  assert.ok(BAR_CELL.minWidth >= TOUCH_MIN && BAR_CELL.minHeight >= TOUCH_MIN);
  assert.ok(RAIL_CELL.minWidth >= TOUCH_MIN && RAIL_CELL.minHeight >= TOUCH_MIN);
  assert.deepEqual([RAIL_CELL.minWidth, RAIL_CELL.minHeight], [88, 64]);
  // four cells fit the narrowest bar: 320 - 2*4 sides, each cell >= 48
  assert.ok((320 - 2 * BAR.sideGapCompact - 8) / 4 >= TOUCH_MIN);
});

test('badge text', () => {
  assert.equal(badgeText(3), '3');
  assert.equal(badgeText(99), '99');
  assert.equal(badgeText(100), '99+');
});

import { mainButtonStyle, columnStyle } from './layout.ts';

test('main buttons: 320 max from 600, untouched on phones; columns never stretch', () => {
  assert.deepEqual(mainButtonStyle(599), {});
  assert.deepEqual(mainButtonStyle(600), { width: '100%', maxWidth: 320, alignSelf: 'center' });
  assert.deepEqual(columnStyle('form'), { width: '100%', maxWidth: 480, alignSelf: 'center' });
});
