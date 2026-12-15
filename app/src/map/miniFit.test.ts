import test from 'node:test';
import assert from 'node:assert/strict';
import { fitMini } from './miniFit.ts';

const BOX = { w: 361, h: 152 };
const BTN = { right: 8, bottom: 8, w: 104, h: 40 };
// an octagon pen and an animal north-east of it, like the mockup
const ring = [[43.9, 51.6], [43.9, 51.61], [43.905, 51.615], [43.91, 51.61], [43.91, 51.6], [43.905, 51.595]].map(([lat, lng]) => ({ lat, lng }));
const inside = (p: { x: number; y: number }) => p.x >= 16 && p.x <= BOX.w - 16 && p.y >= 16 && p.y <= BOX.h - 16;

test('fitMini: everything is whole inside the margin', () => {
  const r = fitMini([...ring, { lat: 43.912, lng: 51.612 }], BOX, BTN)!;
  assert.equal(r.xy.length, ring.length + 1);
  assert.ok(r.xy.every(inside), JSON.stringify(r.xy));
});
test('fitMini: nothing lands under the button in the lower right corner', () => {
  // an animal at the south-east corner would sit under the button in a plain fit
  const r = fitMini([...ring, { lat: 43.896, lng: 51.62 }], BOX, BTN)!;
  const left = BOX.w - BTN.right - BTN.w, top = BOX.h - BTN.bottom - BTN.h;
  assert.ok(r.xy.every((p) => !(p.x > left && p.y > top)), JSON.stringify(r.xy));
  assert.ok(r.xy.every(inside));
});
test('fitMini: one animal alone is placed in the middle of the part above the button, no points or no room is null', () => {
  const r = fitMini([{ lat: 43.9, lng: 51.6 }], BOX, BTN)!;
  assert.ok(inside(r.xy[0]));
  assert.ok(Math.abs(r.xy[0].x - BOX.w / 2) < 1, String(r.xy[0].x));
  assert.equal(fitMini([], BOX, BTN), null);
  assert.equal(fitMini([{ lat: 1, lng: 1 }], { w: 0, h: 152 }, BTN), null);
});
