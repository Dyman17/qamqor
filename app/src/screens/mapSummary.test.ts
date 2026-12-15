import test from 'node:test';
import assert from 'node:assert/strict';
import { nameList, nb, outAnimals, summaryLine } from './mapSummary.ts';

test('outAnimals: only the animals outside the pen, by name', () => {
  const l = [{ name: 'Сарыала', status: 'ok' }, { name: 'Жұлдыз', status: 'danger' }, { name: 'Бота', status: 'danger' }, { name: 'Қара', status: 'warning' }];
  assert.deepEqual(outAnimals(l).map((a) => a.name), ['Бота', 'Жұлдыз']);
  assert.deepEqual(outAnimals([]), []);
});
test('summaryLine: a pair is unbreakable, the dots between pairs are the only break points', () => {
  const s = summaryLine(['На связи: 5 из 5', 'Без загона: 0']);
  assert.equal(s, 'На\u00A0связи:\u00A05\u00A0из\u00A05 · Без\u00A0загона:\u00A00');
  assert.equal(s.split(' ').length, 3, 'only the two spaces around the dot can break');
  assert.equal(nb('a b c'), 'a\u00A0b\u00A0c');
});
test('nameList: two names and the rest as a number', () => {
  assert.deepEqual(nameList(['a', 'b', 'c', 'd']), { shown: ['a', 'b'], more: 2 });
  assert.deepEqual(nameList(['a']), { shown: ['a'], more: 0 });
});
import { summaryCounts } from './mapSummary.ts';
const NOW = Date.parse('2026-12-16T10:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60000).toISOString();
const an = (status: string, penId: string | null, min: number | null, collarId: string | null = 'c') => ({ status, name: status, penId, collarId, lastSeenAt: min == null ? null : ago(min) });
test('summaryCounts: every number comes from one list and online + offline = total', () => {
  const list = [an('ok', 'p', 1), an('ok', 'p', 2), an('danger', null, 1), an('danger', 'p', 1), an('offline', 'p', 11), an('ok', 'p', 600)];
  const c = summaryCounts(list, NOW);
  assert.equal(c.total, 6);
  assert.equal(c.out, 2, 'status danger');
  assert.equal(c.noPen, 1, 'no pen is a different count from "outside"');
  assert.equal(c.offline, 2, 'server offline + a collar silent for 10 hours');
  assert.equal(c.online + c.offline, c.total);
});
test('summaryCounts: an animal without a collar is not "offline" for being quiet; an empty list is all zeros', () => {
  assert.equal(summaryCounts([an('ok', 'p', null, null)], NOW).offline, 0);
  assert.deepEqual(summaryCounts([], NOW), { total: 0, out: 0, noPen: 0, offline: 0, online: 0 });
});
