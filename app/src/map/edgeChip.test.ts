import test from 'node:test';
import assert from 'node:assert/strict';
import { edgeChip, toScreen, distanceText, type Cam } from './edgeChip.ts';

const box = { w: 400, h: 800 };
const insets = { top: 100, right: 0, bottom: 300, left: 0 }; // the free area: y 100..500
const cam: Cam = { center: [51.6, 43.9], zoom: 14 };
const chip = { w: 160, h: 48 };

test('the camera centre is the middle of the free area', () => {
  const p = toScreen(cam, box, insets, 51.6, 43.9);
  assert.ok(Math.abs(p.x - 200) < 1e-6 && Math.abs(p.y - 300) < 1e-6);
});
test('an animal on the screen needs no chip', () => assert.equal(edgeChip(cam, box, insets, [51.6005, 43.9005], chip), null));
test('north, east, south and west of the view: the chip sits on that side with the arrow that way', () => {
  const n = edgeChip(cam, box, insets, [51.6, 44.2], chip)!;
  assert.ok(Math.abs(n.x - 200) < 1 && n.y < 140 && n.angleDeg < 1 || n.angleDeg > 359, `north ${JSON.stringify(n)}`);
  const e = edgeChip(cam, box, insets, [51.9, 43.9], chip)!;
  assert.ok(e.x > 300 && Math.abs(e.y - 300) < 1 && Math.abs(e.angleDeg - 90) < 1, `east ${JSON.stringify(e)}`);
  const s = edgeChip(cam, box, insets, [51.6, 43.6], chip)!;
  assert.ok(s.y > 440 && Math.abs(s.angleDeg - 180) < 1, `south ${JSON.stringify(s)}`);
  const w = edgeChip(cam, box, insets, [51.3, 43.9], chip)!;
  assert.ok(w.x < 100 && Math.abs(w.angleDeg - 270) < 1, `west ${JSON.stringify(w)}`);
});
test('the chip stays inside the free area, whole, whatever the direction', () => {
  for (const [lng, lat] of [[52.5, 44.5], [50.5, 44.5], [52.5, 43.3], [50.5, 43.3], [51.6, 45], [55, 43.9]]) {
    const c = edgeChip(cam, box, insets, [lng, lat], chip)!;
    assert.ok(c.x - 80 >= 0 && c.x + 80 <= 400 && c.y - 24 >= 100 && c.y + 24 <= 500, `${lng},${lat} -> ${c.x},${c.y}`);
  }
});
test('a tablet: the free area starts right of the panel', () => {
  const ins = { top: 0, right: 0, bottom: 0, left: 392 };
  const c = edgeChip(cam, { w: 1280, h: 800 }, ins, [51.3, 43.9], chip)!;
  assert.ok(c.x - 80 >= 392, `${c.x}`);
});
test('an empty free area gives no chip', () => assert.equal(edgeChip(cam, box, { top: 500, right: 0, bottom: 400, left: 0 }, [60, 50], chip), null));
test('distance text: metres under a kilometre, a comma in kilometres', () => {
  assert.equal(distanceText(850, 'м', 'км'), '900 м');
  assert.equal(distanceText(40, 'м', 'км'), '100 м');
  assert.equal(distanceText(1234, 'м', 'км'), '1,2 км');
  assert.equal(distanceText(6000, 'м', 'км'), '6,0 км');
});
