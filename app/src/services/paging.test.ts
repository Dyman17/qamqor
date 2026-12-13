import test from 'node:test';
import assert from 'node:assert/strict';
import { loadAllPages, pagePath, type PageResult } from './paging.ts';

const rows = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ id: `a${from + i}` }));
const pager = (pages: PageResult<{ id: string }>[]) => {
  const calls: (string | null)[] = [];
  return { calls, fetchPage: async (c: string | null) => { calls.push(c); return pages[calls.length - 1]; } };
};

test('follows the cursor through all pages', async () => {
  const p = pager([{ data: rows(0, 100), next: 'a99' }, { data: rows(100, 100), next: 'a199' }, { data: rows(200, 50), next: null }]);
  const r = await loadAllPages(p.fetchPage);
  assert.equal(r.items.length, 250);
  assert.equal(r.truncated, false);
  assert.deepEqual(p.calls, [null, 'a99', 'a199']);
});

test('a single page needs one request', async () => {
  const p = pager([{ data: rows(0, 3), next: null }]);
  assert.deepEqual((await loadAllPages(p.fetchPage)).items.length, 3);
  assert.equal(p.calls.length, 1);
});

test('deduplicates by id across pages', async () => {
  const p = pager([{ data: rows(0, 3), next: 'a2' }, { data: rows(2, 3), next: null }]);
  const r = await loadAllPages(p.fetchPage);
  assert.deepEqual(r.items.map((x) => x.id), ['a0', 'a1', 'a2', 'a3', 'a4']);
});

test('a repeated cursor stops the loop and reports truncation', async () => {
  const p = pager([{ data: rows(0, 2), next: 'x' }, { data: rows(2, 2), next: 'x' }, { data: rows(4, 2), next: null }]);
  const r = await loadAllPages(p.fetchPage);
  assert.equal(r.truncated, true);
  assert.equal(p.calls.length, 2);
  assert.equal(r.items.length, 4);
});

test('the page cap stops the loop and reports truncation', async () => {
  let n = 0;
  const r = await loadAllPages(async () => { n++; return { data: rows(n * 10, 1), next: `c${n}` }; }, 5);
  assert.equal(n, 5);
  assert.equal(r.truncated, true);
  assert.equal(r.items.length, 5);
});

test('a failing page rejects the whole load', async () => {
  await assert.rejects(loadAllPages(async (c) => { if (c) throw new Error('boom'); return { data: rows(0, 1), next: 'a0' }; }), /boom/);
});

test('pagePath encodes the cursor', () => {
  assert.equal(pagePath('/animals', null), '/animals?limit=100');
  assert.equal(pagePath('/animals', 'a b/1'), '/animals?limit=100&cursor=a%20b%2F1');
});
