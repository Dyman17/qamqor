import test from 'node:test';
import assert from 'node:assert/strict';
import { makeScaleWith } from './scaleCore.ts';

const id = (n: number) => n;
const near = (a: number, b: number, eps = 1e-3) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('s table from brief 5.5.1', () => {
  near(makeScaleWith(320, id).s, 0.9);
  near(makeScaleWith(337, id).s, 0.9);
  near(makeScaleWith(338, id).s, 0.9013);
  near(makeScaleWith(340, id).s, 0.9067);
  near(makeScaleWith(360, id).s, 0.96);
  assert.equal(makeScaleWith(375, id).s, 1);
  assert.equal(makeScaleWith(430, id).s, 1);
  assert.equal(makeScaleWith(767, id).s, 1);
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

test('font floor 11: nav 12 at s = 0.9 gives 11, caption 13 gives 11.7', () => {
  const sc = makeScaleWith(320, id);
  assert.equal(sc.fs(12), 11);
  near(sc.fs(13), 11.7);
  near(sc.fs(40), 36);
  near(sc.fs(17), 15.3);
  assert.equal(sc.fs(8), 11);
});

test('lh goes through the injected rounder', () => {
  const sc = makeScaleWith(320, Math.round);
  assert.equal(sc.lh(44), 40); // 39.6
  assert.equal(sc.lh(26), 23); // 23.4
});

test('slop: touch zone is at least 48 real dp at every width', () => {
  const sc = makeScaleWith(320, id);
  near(sc.slop(48), 2.4); // a 48 design px control shrinks to 43.2 at 320: the slop brings it back to 48
  near(sc.slop(36), 7.8);
  assert.equal(sc.slop(56), 0);
  assert.equal(makeScaleWith(375, id).slop(48), 0);
  assert.deepEqual(makeScaleWith(375, id).hit(36), { top: 6, bottom: 6, left: 6, right: 6 });
  for (const w of [320, 337, 375, 600, 768, 1280]) {
    const s = makeScaleWith(w, id);
    for (const n of [24, 36, 44, 48]) assert.ok(n * s.s + 2 * s.slop(n) >= 48 - 1e-9, `w=${w} n=${n}`);
  }
});

test('hairline is the literal 1', () => {
  assert.equal(makeScaleWith(320, id).hairline, 1);
});

test('liftSizes: touch sizes >= 48 and primary actions >= 56 real dp at the smallest phone scale', async () => {
  const { liftSizes } = await import('./scaleCore.ts');
  const lifted = liftSizes({ touch: 43, fab: 40, btnCompact: 43, btn: 50, btnSm: 47, other: 10 });
  assert.deepEqual(lifted, { touch: 48, fab: 48, btnCompact: 48, btn: 56, btnSm: 56, other: 10 });
  assert.equal(liftSizes({ btn: 60, touch: 50 }).btn, 60, 'bigger values stay');
});
