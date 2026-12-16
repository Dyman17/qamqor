import { test } from 'node:test';
import assert from 'node:assert/strict';
import { areaText, lengthText, measureTexts, ringAreaM2, sideM } from './measure.ts';
import { createT } from '../i18n/translate.ts';
import type { Pt } from './geometry.ts';

const ru = createT('ru');
const LAT = 43.9;
const dLng = (m: number) => m / (111_320 * Math.cos((LAT * Math.PI) / 180));
const dLat = (m: number) => m / 110_540;
// 200 x 100 m = 2 ha
const rect: Pt[] = [[51.6, LAT], [51.6 + dLng(200), LAT], [51.6 + dLng(200), LAT + dLat(100)], [51.6, LAT + dLat(100)]];

test('area of a rectangle, either winding, open or closed ring', () => {
  assert.ok(Math.abs(ringAreaM2(rect) - 20_000) < 100, `${ringAreaM2(rect)}`);
  assert.ok(Math.abs(ringAreaM2([...rect].reverse()) - 20_000) < 100);
  assert.equal(ringAreaM2(rect.slice(0, 2)), 0);
  assert.equal(ringAreaM2([...rect, [NaN, 1] as Pt]), 0);
});

test('a side in metres', () => {
  assert.ok(Math.abs(sideM(rect[0], rect[1]) - 200) < 1);
  assert.ok(Number.isNaN(sideM(rect[0], [NaN, 1] as Pt)));
});

test('words: hectares with a decimal comma, small pens in m2, metres below a kilometre and km above', () => {
  assert.equal(areaText(400_000, 'га', 'м²'), '40,0\u00A0га');
  assert.equal(areaText(20_000, 'га', 'м²'), '2,0\u00A0га');
  assert.equal(areaText(12_345_000, 'га', 'м²'), '1\u00A0234,5\u00A0га');
  assert.equal(areaText(840, 'га', 'м²'), '840\u00A0м²');
  assert.equal(areaText(0, 'га', 'м²'), '');
  assert.equal(lengthText(84.4, 'м', 'км'), '84\u00A0м');
  assert.equal(lengthText(0.2, 'м', 'км'), '1\u00A0м');
  assert.equal(lengthText(1340, 'м', 'км'), '1,3\u00A0км');
  assert.equal(lengthText(NaN, 'м', 'км'), '');
});

test('measureTexts: the area from 3 points, the next side from the last point to the crosshair', () => {
  const m = measureTexts(rect, [51.6 + dLng(200), LAT - dLat(84)], ru);
  assert.equal(m.area, '2,0\u00A0га');
  assert.equal(m.side, '272\u00A0м'); // from the last corner (0, 100) m to (200, -84) m
  const one = measureTexts([rect[0]], [51.6, LAT + dLat(50)], ru);
  assert.equal(one.area, null);
  assert.equal(one.side, '50\u00A0м');
  assert.deepEqual(measureTexts([], [51.6, LAT], ru), { area: null, side: null });
  assert.equal(measureTexts(rect, null, ru).side, null);
});

test('a side under 5 m is not said (the crosshair is on the point just placed)', () => {
  assert.equal(measureTexts(rect, [rect[3][0] + dLng(1), rect[3][1]], ru).side, null);
  assert.equal(measureTexts(rect, [rect[3][0] + dLng(4.5), rect[3][1]], ru).side, null);
  assert.equal(measureTexts(rect, [rect[3][0] + dLng(6), rect[3][1]], ru).side, '6\u00A0м');
});
