import test from 'node:test';
import assert from 'node:assert/strict';
import { labelBox, labelCollides } from './labelFit.ts';

test('a marker in the middle of the name hides it, one well away does not', () => {
  const at = { x: 100, y: 100 };
  assert.equal(labelCollides(at, 'Загон Степной', [{ x: 100, y: 98 }]), true);
  assert.equal(labelCollides(at, 'Загон Степной', [{ x: 100, y: 160 }]), false);
  assert.equal(labelCollides(at, 'Загон Степной', [{ x: 10, y: 100 }]), false);
});

test('a marker whose edge touches the end of the name hides it; no markers, nothing hidden', () => {
  const at = { x: 100, y: 100 };
  const k = labelBox(at, 'Загон Степной');
  assert.equal(labelCollides(at, 'Загон Степной', [{ x: k.r + 10, y: 100 }]), true);
  assert.equal(labelCollides(at, 'Загон Степной', []), false);
});

test('the box grows with the text', () => {
  const a = labelBox({ x: 0, y: 0 }, 'Қора');
  const b = labelBox({ x: 0, y: 0 }, 'Қора Солтүстік Үлкен');
  assert.ok(b.r - b.l > a.r - a.l);
});
