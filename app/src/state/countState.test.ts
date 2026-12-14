import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countKind, countNote, countText } from './countState.ts';

test('no data yet: a dash and a loading label, never 0', () => {
  const k = countKind({ data: null, error: null, loading: true });
  assert.equal(k, 'loading');
  assert.equal(countText(k, 0), '—');
  assert.equal(countNote(k), 'count.loading');
});
test('failed first load: a dash and an unavailable label', () => {
  const k = countKind({ data: null, error: 'x', loading: false });
  assert.equal(k, 'unavailable');
  assert.equal(countText(k, 0), '—');
  assert.equal(countNote(k), 'count.unavailable');
});
test('loaded: the real number, even a real 0', () => {
  const k = countKind({ data: [], error: null, loading: false });
  assert.equal(countText(k, 0), '0');
  assert.equal(countNote(k), null);
});
test('refresh failed after a good load: the kept number is marked outdated', () => {
  const k = countKind({ data: [1, 2], error: 'x', loading: false });
  assert.equal(k, 'outdated');
  assert.equal(countText(k, 2), '2');
  assert.equal(countNote(k), 'count.outdated');
});
test('a refresh in progress keeps the number as known', () => {
  assert.equal(countKind({ data: [1], error: null, loading: true }), 'known');
});
