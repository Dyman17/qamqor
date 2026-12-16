import test from 'node:test';
import assert from 'node:assert/strict';
import { majorityPen, showPen, visibleHerd, rowSubKind } from './herdRows.ts';

const herd = (...ids: Array<string | null>) => ids.map((penId) => ({ penId }));

test('majorityPen: the most common pen, a tie goes to the first met, empty herd is undefined', () => {
  assert.equal(majorityPen(herd('a', 'b', 'a')), 'a');
  assert.equal(majorityPen(herd('b', 'a', 'a', 'b')), 'b');
  assert.equal(majorityPen(herd(null, null, 'a')), null);
  assert.equal(majorityPen([]), undefined);
});

test('showPen: only the animals that differ from the majority', () => {
  const h = herd('north', 'north', 'north', 'south', null);
  assert.deepEqual(h.map((a) => showPen(a, h)), [false, false, false, true, true]);
});

test('showPen: a herd of one, or all in the same pen, or all without a pen, shows no pen', () => {
  assert.equal(showPen({ penId: 'a' }, herd('a')), false);
  assert.equal(showPen({ penId: 'a' }, herd('a', 'a')), false);
  assert.equal(showPen({ penId: null }, herd(null, null)), false);
});

import { sortHerd, severity } from './herdRows.ts';

test('sortHerd: problems first (danger, warning), then offline and unknown, then ok; by name inside a group; the input is not changed', () => {
  const input = [
    { status: 'ok', name: 'Сарыала' },
    { status: 'danger', name: 'Бота' },
    { status: 'ok', name: 'Ақбота' },
    { status: 'offline', name: 'Қара' },
    { status: 'warning', name: 'Қарашолақ' },
    { status: 'weird', name: 'Алтын' },
  ];
  const copy = JSON.stringify(input);
  assert.deepEqual(sortHerd(input).map((a) => a.name), ['Бота', 'Қарашолақ', 'Алтын', 'Қара', 'Ақбота', 'Сарыала']);
  assert.equal(JSON.stringify(input), copy);
  assert.ok(severity('danger') < severity('warning') && severity('warning') < severity('offline') && severity('offline') < severity('ok'));
});

// the demo herd in the order the server returns it: what the screen renders is visibleHerd(...).shown, row by row
const demo = [
  { id: '1', name: 'Ақбота', tag: 'KZ-SM-001', status: 'ok' },
  { id: '2', name: 'Сарыала', tag: 'KZ-SM-002', status: 'ok' },
  { id: '3', name: 'Қарашолақ', tag: 'KZ-SM-003', status: 'warning' },
  { id: '4', name: 'Жұлдыз', tag: 'KZ-SM-004', status: 'ok' },
  { id: '5', name: 'Бота', tag: 'KZ-SM-005', status: 'danger' },
];
test('visibleHerd: the rows of the herd screen, outside the zone first, then attention, then the rest by name', () => {
  assert.deepEqual(visibleHerd(demo, '', 'all').shown.map((a) => a.name), ['Бота', 'Қарашолақ', 'Ақбота', 'Жұлдыз', 'Сарыала']);
});
test('visibleHerd: search by name or tag, the status chip, and an empty result keeps the search matches for the empty message', () => {
  assert.deepEqual(visibleHerd(demo, ' 003 ', 'all').shown.map((a) => a.id), ['3']);
  assert.deepEqual(visibleHerd(demo, 'бота', 'all').shown.map((a) => a.id), ['5', '1']);
  assert.deepEqual(visibleHerd(demo, '', 'ok').shown.map((a) => a.id), ['1', '4', '2']);
  const none = visibleHerd(demo, 'сарыала', 'danger');
  assert.equal(none.shown.length, 0);
  assert.equal(none.searchMatches.length, 1);
});

test('rowSubKind: an out-of-zone animal says the distance, or only its tag; never "no pen" next to the status word', () => {
  assert.equal(rowSubKind({ status: 'danger', penId: null }, true, true), 'out');
  assert.equal(rowSubKind({ status: 'danger', penId: null }, true, false), 'tag');
  assert.equal(rowSubKind({ status: 'danger', penId: 'p2' }, true, false), 'pen');
  assert.equal(rowSubKind({ status: 'ok', penId: null }, true, false), 'pen');
  assert.equal(rowSubKind({ status: 'ok', penId: 'p1' }, false, false), 'tag');
});
