import test from 'node:test';
import assert from 'node:assert/strict';
import { isStillTap, TAP_SLOP_DP } from './tapGuard.ts';

test('a press that stayed put is a tap; a drag across the chip, or a press with no start, is not', () => {
  assert.equal(isStillTap({ x: 100, y: 100 }, { x: 103, y: 104 }), true);
  assert.equal(isStillTap({ x: 100, y: 100 }, { x: 100 + TAP_SLOP_DP, y: 100 }), true);
  assert.equal(isStillTap({ x: 100, y: 100 }, { x: 100 + TAP_SLOP_DP + 1, y: 100 }), false);
  assert.equal(isStillTap({ x: 300, y: 450 }, { x: 60, y: 450 }), false, 'a pan that began on the chip');
  assert.equal(isStillTap(null, { x: 1, y: 1 }), false);
  assert.equal(isStillTap({ x: 1, y: 1 }, null), false);
});
