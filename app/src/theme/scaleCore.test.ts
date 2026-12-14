import test from 'node:test';
import assert from 'node:assert/strict';
import { makeScaleWith } from './scaleCore.ts';

const id = (n: number) => n;
const near = (a: number, b: number, eps = 1e-3) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('design v5: the phone does not shrink, s is 1 at every width', () => {
  for (const w of [320, 337, 338, 340, 360, 375, 430, 600, 767, 768, 1280]) assert.equal(makeScaleWith(w, id).s, 1, String(w));
});

test('tablet uses s = 1 and is never compact', () => {
  const t = makeScaleWith(768, id);
  assert.equal(t.s, 1);
  assert.equal(t.tablet, true);
  assert.equal(t.compact, false);
  assert.equal(makeScaleWith(767, id).tablet, false);
});

test('compact is a binary switch at 337.5', () => {
  assert.equal(makeScaleWith(320, id).compact, true);
  assert.equal(makeScaleWith(337, id).compact, true);
  assert.equal(makeScaleWith(337.49, id).compact, true);
  assert.equal(makeScaleWith(337.5, id).compact, false);
  assert.equal(makeScaleWith(338, id).compact, false);
  assert.equal(makeScaleWith(375, id).compact, false);
});

test('s = 1 is the identity (acceptance criterion)', () => {
  const sc = makeScaleWith(375, id);
  for (const n of [4, 12, 13, 16, 17, 26, 40, 56]) {
    assert.equal(sc.sz(n), n);
    assert.equal(sc.lh(n), n);
  }
  for (const n of [11, 12, 13, 16, 17, 26, 40]) assert.equal(sc.fs(n), n);
});

test('font floor 11: smaller sizes are lifted, the rest is untouched', () => {
  const sc = makeScaleWith(320, id);
  assert.equal(sc.fs(12), 12);
  assert.equal(sc.fs(14), 14);
  assert.equal(sc.fs(22), 22);
  assert.equal(sc.fs(8), 11);
});

test('lh goes through the injected rounder', () => {
  const calls: number[] = [];
  const sc = makeScaleWith(320, (n) => (calls.push(n), Math.round(n)));
  assert.equal(sc.lh(28), 28);
  assert.deepEqual(calls, [28]);
});

test('slop: touch zone is at least 48 dp at every width (a 40 button gets 4 per side, a 32 chip 8)', () => {
  const sc = makeScaleWith(320, id);
  assert.equal(sc.slop(40), 4);
  assert.equal(sc.slop(32), 8);
  assert.equal(sc.slop(48), 0);
  assert.equal(sc.slop(56), 0);
  assert.deepEqual(makeScaleWith(375, id).hit(36), { top: 6, bottom: 6, left: 6, right: 6 });
  for (const w of [320, 337, 375, 600, 768, 1280]) {
    const s = makeScaleWith(w, id);
    for (const n of [24, 32, 36, 40, 44, 48]) assert.ok(n * s.s + 2 * s.slop(n) >= 48 - 1e-9, `w=${w} n=${n}`);
  }
});

test('hairline is the literal 1', () => {
  assert.equal(makeScaleWith(320, id).hairline, 1);
});

test('liftSizes: touch sizes >= 48 and the main button >= 56; the 40 small button stays 40', async () => {
  const { liftSizes } = await import('./scaleCore.ts');
  const lifted = liftSizes({ touch: 43, fab: 40, btnCompact: 43, btn: 50, btnSm: 40, other: 10 });
  assert.deepEqual(lifted, { touch: 48, fab: 48, btnCompact: 48, btn: 56, btnSm: 40, other: 10 });
  assert.equal(liftSizes({ btn: 60, touch: 50 }).btn, 60, 'bigger values stay');
});
