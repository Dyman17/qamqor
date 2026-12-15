import test from 'node:test';
import assert from 'node:assert/strict';
import { nameList, nb, outAnimals, summaryLine } from './mapSummary.ts';

test('outAnimals: only the animals outside the pen, by name', () => {
  const l = [{ name: 'Сарыала', status: 'ok' }, { name: 'Жұлдыз', status: 'danger' }, { name: 'Бота', status: 'danger' }, { name: 'Қара', status: 'warning' }];
  assert.deepEqual(outAnimals(l).map((a) => a.name), ['Бота', 'Жұлдыз']);
  assert.deepEqual(outAnimals([]), []);
});
test('summaryLine: a pair is unbreakable, the dots between pairs are the only break points', () => {
  const s = summaryLine(['На связи: 5 из 5', 'Не в загоне: 0']);
  assert.equal(s, 'На\u00A0связи:\u00A05\u00A0из\u00A05 · Не\u00A0в\u00A0загоне:\u00A00');
  assert.equal(s.split(' ').length, 3, 'only the two spaces around the dot can break');
  assert.equal(nb('a b c'), 'a\u00A0b\u00A0c');
});
test('nameList: two names and the rest as a number', () => {
  assert.deepEqual(nameList(['a', 'b', 'c', 'd']), { shown: ['a', 'b'], more: 2 });
  assert.deepEqual(nameList(['a']), { shown: ['a'], more: 0 });
});
