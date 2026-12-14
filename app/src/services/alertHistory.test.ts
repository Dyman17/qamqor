import test from 'node:test';
import assert from 'node:assert/strict';
import { createAlertHistory, type AlertHistorySnapshot } from './alertHistory.ts';
import type { PageResult } from './paging.ts';

type Row = { id: string; v?: number };
const rows = (from: number, n: number): Row[] => Array.from({ length: n }, (_, i) => ({ id: `a${from + i}` }));

/** A fake server: `total` rows, 100 per page, the cursor is the index of the next row. */
function server(total: number) {
  const calls: (string | null)[] = [];
  const fetchPage = async (cursor: string | null): Promise<PageResult<Row>> => {
    calls.push(cursor);
    const from = cursor ? Number(cursor) : 0;
    const to = Math.min(from + 100, total);
    return { data: rows(from, to - from), next: to < total ? String(to) : null };
  };
  return { calls, fetchPage };
}
function make(fetchPage: (c: string | null) => Promise<PageResult<Row>>) {
  const snaps: AlertHistorySnapshot<Row>[] = [];
  const h = createAlertHistory<Row>(fetchPage, (s) => snaps.push(s));
  return { h, snaps, last: () => h.snapshot() };
}
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
async function readAll(h: ReturnType<typeof make>['h']) {
  await h.refresh();
  for (let i = 0; i < 50 && h.snapshot().next; i++) await h.more();
}

for (const total of [0, 1, 100, 101, 1001]) {
  test(`reads ${total} rows to the end, one page at a time`, async () => {
    const s = server(total);
    const { h, last } = make(s.fetchPage);
    await readAll(h);
    assert.equal(last().items.length, total);
    assert.equal(last().next, null);
    assert.equal(last().loaded, true);
    assert.equal(last().loop, false);
    assert.equal(last().loading, null);
    assert.equal(s.calls.length, Math.max(1, Math.ceil(total / 100)));
    assert.equal(new Set(last().items.map((x) => x.id)).size, total);
  });
}

test('refresh requests only the first page', async () => {
  const s = server(1001);
  const { h, last } = make(s.fetchPage);
  await h.refresh();
  assert.deepEqual(s.calls, [null]);
  assert.equal(last().items.length, 100);
  assert.equal(last().next, '100');
});

test('the initial snapshot is empty and not loaded', () => {
  const { h } = make(server(5).fetchPage);
  assert.deepEqual(h.snapshot(), { items: [], next: null, loading: null, refreshError: null, moreError: null, loop: false, loaded: false });
});

test('loading is initial on the first load', async () => {
  const d = deferred<PageResult<Row>>();
  const { h, last } = make(() => d.promise);
  const p = h.refresh();
  assert.equal(last().loading, 'initial');
  d.resolve({ data: rows(0, 1), next: null });
  await p;
  assert.equal(last().loaded, true);
});

test('a second refresh shows loading refresh while the list stays', async () => {
  const s = server(5);
  const { h, last } = make(s.fetchPage);
  await h.refresh();
  const d = deferred<PageResult<Row>>();
  let n = 0;
  const h2 = createAlertHistory<Row>(() => (n++ === 0 ? Promise.resolve({ data: rows(0, 2), next: null }) : d.promise), () => {});
  await h2.refresh();
  const p = h2.refresh();
  assert.equal(h2.snapshot().loading, 'refresh');
  assert.equal(h2.snapshot().items.length, 2);
  d.resolve({ data: rows(0, 3), next: null });
  await p;
  assert.equal(h2.snapshot().items.length, 3);
  assert.equal(last().items.length, 5);
});

test('rows with the same id on neighbouring pages appear once, the later row wins in place', async () => {
  const pages: PageResult<Row>[] = [
    { data: [{ id: 'a', v: 1 }, { id: 'b', v: 1 }], next: 'p2' },
    { data: [{ id: 'b', v: 2 }, { id: 'c', v: 1 }], next: null },
  ];
  let i = 0;
  const { h, last } = make(async () => pages[i++]);
  await h.refresh();
  await h.more();
  assert.deepEqual(last().items, [{ id: 'a', v: 1 }, { id: 'b', v: 2 }, { id: 'c', v: 1 }]);
});

test('an empty page with a continuation is not the end', async () => {
  const pages: PageResult<Row>[] = [
    { data: rows(0, 2), next: 'p2' },
    { data: [], next: 'p3' },
    { data: rows(2, 1), next: null },
  ];
  let i = 0;
  const { h, last } = make(async () => pages[i++]);
  await h.refresh();
  await h.more();
  assert.equal(last().next, 'p3');
  assert.equal(last().loop, false);
  await h.more();
  assert.equal(last().items.length, 3);
  assert.equal(last().next, null);
});

test('a cursor sequence A, B, A is a loop: stop, do not call it the end', async () => {
  const calls: (string | null)[] = [];
  const next: Record<string, string> = { start: 'A', A: 'B', B: 'A' };
  const { h, last } = make(async (c) => {
    calls.push(c);
    return { data: rows(calls.length * 10, 1), next: next[c ?? 'start'] };
  });
  await h.refresh();
  await h.more(); // cursor A -> B
  await h.more(); // cursor B -> A, A already used
  assert.equal(last().loop, true);
  assert.notEqual(last().next, null);
  const before = calls.length;
  await h.more();
  assert.equal(calls.length, before, 'more() does nothing on a loop');
  assert.equal(last().items.length, 3);
});

test('a cursor equal to the one just requested is a loop', async () => {
  const { h, last } = make(async (c) => ({ data: rows(c ? 5 : 0, 1), next: 'X' }));
  await h.refresh();
  await h.more();
  await h.more();
  assert.equal(last().loop, true);
});

test('refresh({ reset: true }) clears the loop and the used cursors', async () => {
  const next: Record<string, string> = { start: 'A', A: 'A' };
  let broken = true;
  const { h, last } = make(async (c) => (broken ? { data: rows(c ? 1 : 0, 1), next: next[c ?? 'start'] } : { data: rows(c ? 7 : 0, 1), next: c ? null : 'A' }));
  await h.refresh();
  await h.more();
  await h.more();
  assert.equal(last().loop, true);
  broken = false;
  await h.refresh({ reset: true });
  assert.equal(last().loop, false);
  assert.equal(last().items.length, 1, 'a reset replaces everything');
  await h.more();
  assert.equal(last().loop, false, 'cursor A is fresh again after a reset');
});

test('a failing continuation keeps the rows and the cursor, a retry succeeds', async () => {
  let fail = true;
  const s = server(250);
  const { h, last } = make(async (c) => {
    if (c === '100' && fail) throw new Error('boom');
    return s.fetchPage(c);
  });
  await h.refresh();
  await h.more();
  assert.ok(last().moreError instanceof Error);
  assert.equal(last().refreshError, null);
  assert.equal(last().items.length, 100);
  assert.equal(last().next, '100');
  assert.equal(last().loading, null);
  assert.equal(last().loop, false);
  fail = false;
  await h.more();
  assert.equal(last().moreError, null);
  assert.equal(last().items.length, 200);
  await h.more();
  assert.equal(last().next, null);
  assert.equal(last().items.length, 250);
});

test('a failed cursor is not marked as used: retrying it is not a loop', async () => {
  let fail = true;
  const { h, last } = make(async (c) => {
    if (c === 'A' && fail) throw new Error('x');
    return { data: rows(c ? 1 : 0, 1), next: c ? null : 'A' };
  });
  await h.refresh();
  await h.more();
  assert.ok(last().moreError);
  assert.equal(last().loop, false);
  fail = false;
  await h.more();
  assert.equal(last().loop, false);
  assert.equal(last().next, null);
  assert.equal(last().items.length, 2);
});

test('a failing first load leaves nothing and not loaded; a failing refresh keeps the old list', async () => {
  let fail = true;
  const { h, last } = make(async () => {
    if (fail) throw new Error('down');
    return { data: rows(0, 2), next: null };
  });
  await h.refresh();
  assert.equal(last().loaded, false);
  assert.equal(last().items.length, 0);
  assert.ok(last().refreshError);
  fail = false;
  await h.refresh();
  assert.equal(last().refreshError, null);
  assert.equal(last().items.length, 2);
  fail = true;
  await h.refresh();
  assert.equal(last().items.length, 2, 'old list stays');
  assert.equal(last().loaded, true);
  assert.ok(last().refreshError);
});

test('two quick more() calls make one request', async () => {
  const d = deferred<PageResult<Row>>();
  let n = 0;
  const calls: (string | null)[] = [];
  const { h, last } = make((c) => {
    calls.push(c);
    return n++ === 0 ? Promise.resolve({ data: rows(0, 1), next: 'p2' }) : d.promise;
  });
  await h.refresh();
  const p1 = h.more();
  const p2 = h.more();
  assert.equal(last().loading, 'more');
  d.resolve({ data: rows(1, 1), next: null });
  await Promise.all([p1, p2]);
  assert.equal(calls.length, 2);
  assert.equal(last().items.length, 2);
});

test('more() does nothing before the first load and at the end', async () => {
  const s = server(3);
  const { h } = make(s.fetchPage);
  await h.more();
  assert.equal(s.calls.length, 0);
  await h.refresh();
  await h.more();
  assert.equal(s.calls.length, 1);
});

test('refresh during a continuation discards the late continuation', async () => {
  const slow = deferred<PageResult<Row>>();
  const calls: (string | null)[] = [];
  const { h, last } = make((c) => {
    calls.push(c);
    if (c === 'p2') return slow.promise;
    return Promise.resolve({ data: rows(100, 1), next: 'p2' });
  });
  await h.refresh();
  const more = h.more();
  const fresh = h.refresh();
  await fresh;
  const afterRefresh = last();
  slow.resolve({ data: rows(999, 5), next: null });
  await more;
  assert.deepEqual(last().items, afterRefresh.items);
  assert.equal(last().next, 'p2');
  assert.equal(last().loading, null);
});

test('the late finally of an old generation does not clear the loading of the new one', async () => {
  const first = deferred<PageResult<Row>>();
  const second = deferred<PageResult<Row>>();
  let n = 0;
  const { h, last } = make(() => (n++ === 0 ? first.promise : second.promise));
  const p1 = h.refresh();
  const p2 = h.refresh();
  first.resolve({ data: rows(0, 1), next: null });
  await p1;
  assert.notEqual(last().loading, null, 'the second refresh is still running');
  assert.equal(last().items.length, 0, 'the stale response is not applied');
  second.resolve({ data: rows(10, 2), next: null });
  await p2;
  assert.equal(last().loading, null);
  assert.deepEqual(last().items.map((x) => x.id), ['a10', 'a11']);
});

test('a stale failure does not set an error on the new generation', async () => {
  const first = deferred<PageResult<Row>>();
  const second = deferred<PageResult<Row>>();
  let n = 0;
  const { h, last } = make(() => (n++ === 0 ? first.promise : second.promise));
  const p1 = h.refresh();
  const p2 = h.refresh();
  first.reject(new Error('old'));
  await p1;
  assert.equal(last().refreshError, null);
  second.resolve({ data: rows(0, 1), next: null });
  await p2;
  assert.equal(last().refreshError, null);
});

test('dispose: a late response of a disposed instance (farm change) never reaches the listener', async () => {
  const d = deferred<PageResult<Row>>();
  const snaps: unknown[] = [];
  const h = createAlertHistory<Row>(() => d.promise, (s) => snaps.push(s));
  const p = h.refresh();
  const countBefore = snaps.length;
  h.dispose();
  d.resolve({ data: rows(0, 3), next: null });
  await p;
  assert.equal(snaps.length, countBefore);
  assert.equal(h.snapshot().items.length, 0);
  await h.refresh();
  await h.more();
  assert.equal(snaps.length, countBefore, 'a disposed instance stays silent');
});

test('a thrown listener-free failure of more() after dispose is swallowed', async () => {
  const d = deferred<PageResult<Row>>();
  let n = 0;
  const { h } = make(() => (n++ === 0 ? Promise.resolve({ data: rows(0, 1), next: 'p2' }) : d.promise));
  await h.refresh();
  const p = h.more();
  h.dispose();
  d.reject(new Error('late'));
  await p;
});


// --- refresh walks the log along fresh cursors ---

type Al = { id: string; createdAt: number; status: string };
const BASE = 1_000_000;
const rid = (i: number) => `r${String(i).padStart(3, '0')}`;
/** the cursor of row i as it is initially (createdAt + id, like encodeAlertCursor on the server) */
const cur = (i: number) => `${BASE - i * 10}|${rid(i)}`;

/** Keyset semantics (server a03f0d7): order createdAt desc, id asc; the cursor carries the key of the last row; the next page is strictly after it. */
function realServer(n: number) {
  const rowsList: Al[] = Array.from({ length: n }, (_, i) => ({ id: rid(i), createdAt: BASE - i * 10, status: 'ACTIVE' }));
  const calls: (string | null)[] = [];
  const sorted = () => [...rowsList].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1));
  let failOn: ((cursor: string | null, callNo: number) => boolean) | null = null;
  let gate: ((cursor: string | null, callNo: number) => Promise<void> | undefined) | null = null;
  const fetchPage = async (cursor: string | null): Promise<PageResult<Al>> => {
    calls.push(cursor);
    const callNo = calls.length;
    if (failOn?.(cursor, callNo)) throw new Error('network');
    await gate?.(cursor, callNo);
    let all = sorted();
    if (cursor) {
      const [c, id] = cursor.split('|');
      const createdAt = Number(c);
      all = all.filter((x) => x.createdAt < createdAt || (x.createdAt === createdAt && x.id > id));
    }
    const items = all.slice(0, 100).map((x) => ({ ...x }));
    const last = items[items.length - 1];
    return { data: items, next: all.length > 100 && last ? `${last.createdAt}|${last.id}` : null };
  };
  return {
    rowsList, calls, fetchPage, sorted,
    row: (id: string) => rowsList.find((x) => x.id === id)!,
    failOn: (f: typeof failOn) => { failOn = f; },
    gate: (g: typeof gate) => { gate = g; },
  };
}
function makeReal(srv: ReturnType<typeof realServer>) {
  const snaps: AlertHistorySnapshot<Al>[] = [];
  const h = createAlertHistory<Al>(srv.fetchPage, (s) => snaps.push(s));
  return { h, snaps, last: () => h.snapshot() };
}

test('a late event at position 101 after 100 loaded rows (next was null) becomes reachable', async () => {
  const srv = realServer(100);
  const { h, last } = makeReal(srv);
  await h.refresh();
  assert.equal(last().next, null);
  srv.rowsList.push({ id: 'late', createdAt: BASE - 1000, status: 'ACTIVE' });
  await h.refresh();
  assert.equal(last().items.length, 100);
  assert.equal(last().next, cur(99), 'the log is longer now: the cursor appears');
  await h.more();
  assert.equal(last().items.length, 101);
  assert.equal(last().items[100].id, 'late');
  assert.equal(last().next, null);
});

test('the cursor row moves from position 100 to 150: no row is lost after a refresh', async () => {
  const srv = realServer(250);
  const { h, last } = makeReal(srv);
  await h.refresh();
  assert.equal(last().next, cur(99));
  srv.row(rid(99)).createdAt = BASE - 1505; // now between r150 and r151
  await h.refresh();
  const want = srv.sorted().slice(0, 200).map((x) => x.id);
  assert.deepEqual(last().items.map((x) => x.id), want, 'one extra page was loaded because the old last row was missing');
  assert.ok(last().items.some((x) => x.id === rid(99)));
  assert.equal(new Set(last().items.map((x) => x.id)).size, 200);
});

test('refresh loads as many pages as before and stops there when the last row is still present', async () => {
  const srv = realServer(450);
  const { h, last } = makeReal(srv);
  await h.refresh();
  await h.more();
  await h.more();
  assert.equal(last().items.length, 300);
  srv.calls.length = 0;
  await h.refresh();
  assert.equal(srv.calls.length, 3);
  assert.deepEqual(srv.calls, [null, cur(99), cur(199)]);
  assert.equal(last().items.length, 300);
  assert.equal(last().next, cur(299));
});

test('new events above: the walk loads the pages again, the old last row is pushed out, one extra page covers it', async () => {
  const srv = realServer(450);
  const { h, last } = makeReal(srv);
  await h.refresh();
  await h.more();
  const prevLast = last().items[199].id;
  for (let i = 0; i < 5; i++) srv.rowsList.push({ id: `new${i}`, createdAt: BASE + 100 - i, status: 'ACTIVE' });
  await h.refresh();
  assert.equal(last().items.length, 300, '2 pages + 1 extra, the previously last row is still there');
  assert.ok(last().items.some((x) => x.id === prevLast));
  assert.equal(last().items[0].id, 'new0');
});

test('an alert on page 2 resolved by the server is RESOLVED after a refresh', async () => {
  const srv = realServer(250);
  const { h, last } = makeReal(srv);
  await h.refresh();
  await h.more();
  assert.equal(last().items[150].status, 'ACTIVE');
  srv.row(rid(150)).status = 'RESOLVED';
  await h.refresh();
  assert.equal(last().items[150].status, 'RESOLVED');
  assert.equal(last().items.length, 200);
});

test('a failure in the middle of the walk keeps the old snapshot untouched', async () => {
  const srv = realServer(450);
  const { h, last } = makeReal(srv);
  await h.refresh();
  await h.more();
  await h.more();
  const before = last();
  srv.row(rid(10)).status = 'RESOLVED';
  srv.failOn((cursor) => cursor === cur(199));
  await h.refresh();
  assert.ok(last().refreshError);
  assert.equal(last().loading, null);
  assert.deepEqual(last().items, before.items, 'nothing was replaced');
  assert.equal(last().next, before.next);
  srv.failOn(null);
  await h.more(); // the old cursors still work
  assert.equal(last().items.length, 400);
  assert.ok(last().refreshError, 'a successful more() does not hide the failed refresh');
  assert.equal(last().moreError, null);
  await h.refresh();
  assert.equal(last().refreshError, null);
  assert.equal(last().items[10].status, 'RESOLVED');
});

test('a failed more() does not clear a refresh error and a refresh clears both', async () => {
  const srv = realServer(450);
  const { h, last } = makeReal(srv);
  await h.refresh();
  srv.failOn(() => true);
  await h.refresh();
  await h.more();
  assert.ok(last().refreshError);
  assert.ok(last().moreError);
  srv.failOn(null);
  await h.refresh();
  assert.equal(last().refreshError, null);
  assert.equal(last().moreError, null);
});

test('a repeated cursor during the walk is a loop', async () => {
  let first = true;
  const { h, last } = make(async (c) => {
    if (c === null) return { data: rows(0, 1), next: 'A' };
    if (c === 'A') return { data: rows(1, 1), next: 'B' };
    if (c === 'B') return { data: rows(2, 1), next: 'A' };
    throw new Error('unexpected');
  });
  await h.refresh();
  await h.more();
  await h.more();
  assert.equal(last().loop, true);
  first = false;
  await h.refresh(); // walks null, A, B and sees A again
  assert.equal(last().loop, true);
  assert.equal(last().items.length, 3);
  assert.ok(!first);
});

test('dispose during page 2 of a 4 page walk: page 3 is never requested', async () => {
  const srv = realServer(450);
  const { h, snaps, last } = makeReal(srv);
  await h.refresh();
  await h.more();
  await h.more();
  await h.more(); // 4 pages loaded: the walk wants 4
  assert.equal(last().items.length, 400);
  const gate = deferred<void>();
  srv.calls.length = 0;
  srv.gate((_c, callNo) => (callNo === 2 ? gate.promise : undefined));
  const p = h.refresh();
  while (srv.calls.length < 2) await new Promise((r) => setImmediate(r)); // the walk waits for its page 2
  const n = snaps.length;
  h.dispose();
  gate.resolve();
  await p;
  await new Promise((r) => setImmediate(r));
  assert.equal(srv.calls.length, 2, 'no third page after dispose');
  assert.equal(snaps.length, n, 'nothing is published after dispose');
});

test('a failure on page 2 of the refresh walk keeps the old snapshot', async () => {
  const srv = realServer(450);
  const { h, last } = makeReal(srv);
  await h.refresh();
  await h.more();
  await h.more();
  const before = last();
  srv.failOn((cursor) => cursor === cur(99)); // page 2 of the walk
  await h.refresh();
  assert.ok(last().refreshError);
  assert.deepEqual(last().items, before.items);
  assert.equal(last().next, before.next);
  assert.equal(last().loading, null);
});

test('a second refresh supersedes the walk of the first', async () => {
  const srv = realServer(450);
  const { h, last } = makeReal(srv);
  await h.refresh();
  await h.more();
  const p1 = h.refresh();
  const p2 = h.refresh();
  await Promise.all([p1, p2]);
  assert.equal(last().loading, null);
  assert.equal(last().items.length, 200);
});

// --- keyset: moving rows lose nothing ---

test('a row moves from position 100 to 150 before more(): nothing is lost, no duplicates', async () => {
  const srv = realServer(250);
  const { h, last } = makeReal(srv);
  await h.refresh();
  srv.row(rid(99)).createdAt = BASE - 1505;
  await h.more();
  while (last().next) await h.more();
  const ids = last().items.map((x) => x.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.length, 250, 'every row of the log is reached');
});

test('a row moves from page 2 to page 3 between two pages: refresh and more() lose nothing', async () => {
  const srv = realServer(350);
  const { h, last } = makeReal(srv);
  await h.refresh();
  await h.more();
  srv.row(rid(150)).createdAt = BASE - 2505; // to position ~250
  await h.refresh();
  assert.deepEqual(last().items.map((x) => x.id), srv.sorted().slice(0, 200).map((x) => x.id));
  await h.more();
  const ids = last().items.map((x) => x.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes(rid(150)), 'the moved row is reached on page 3');
  assert.equal(ids.length, 300);
});

// --- update() during a request ---

test('update() during a refresh walk is not overwritten by the older page data', async () => {
  const srv = realServer(250);
  const { h, last } = makeReal(srv);
  await h.refresh();
  await h.more();
  const gate = deferred<void>();
  srv.calls.length = 0;
  srv.gate((_c, callNo) => (callNo === 2 ? gate.promise : undefined));
  const p = h.refresh();
  while (srv.calls.length < 2) await new Promise((r) => setImmediate(r));
  h.update({ ...srv.row(rid(5)), status: 'RESOLVED' }); // page 1 of the walk was already read as ACTIVE
  h.update({ ...srv.row(rid(150)), status: 'RESOLVED' }); // page 2 will still say ACTIVE
  gate.resolve();
  await p;
  assert.equal(last().items[5].status, 'RESOLVED');
  assert.equal(last().items[150].status, 'RESOLVED');
});

test('an update kept during a walk is dropped after publishing: the next refresh shows the server', async () => {
  const srv = realServer(250);
  const { h, last } = makeReal(srv);
  await h.refresh();
  const gate = deferred<void>();
  srv.gate((_c, callNo) => (callNo === 2 ? gate.promise : undefined));
  srv.calls.length = 0;
  const p = h.refresh();
  await new Promise((r) => setImmediate(r));
  h.update({ ...srv.row(rid(3)), status: 'RESOLVED' });
  gate.resolve();
  await p;
  assert.equal(last().items[3].status, 'RESOLVED');
  srv.gate(null);
  await h.refresh(); // the server still says ACTIVE
  assert.equal(last().items[3].status, 'ACTIVE');
});

test('an update never adds a row the new snapshot does not contain', async () => {
  const srv = realServer(250);
  const { h, last } = makeReal(srv);
  await h.refresh();
  await h.more();
  const gate = deferred<void>();
  srv.calls.length = 0;
  srv.gate((_c, callNo) => (callNo === 2 ? gate.promise : undefined));
  const p = h.refresh();
  while (srv.calls.length < 2) await new Promise((r) => setImmediate(r));
  const moved = srv.row(rid(150));
  h.update({ ...moved, status: 'RESOLVED' });
  gate.resolve();
  srv.rowsList.splice(srv.rowsList.indexOf(moved), 1); // gone from the log before the walk ends is fine: it is not in the data
  await p;
  const ids = last().items.map((x) => x.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every((id) => srv.rowsList.some((x) => x.id === id) || id === rid(150)));
});

test('update() during more() survives a stale copy of the row on the incoming page', async () => {
  const srv = realServer(250);
  const { h, last } = makeReal(srv);
  await h.refresh();
  // r050 is already loaded; it moves down so that page 2 carries a (stale) ACTIVE copy of it
  srv.row(rid(50)).createdAt = BASE - 1505;
  const gate = deferred<void>();
  srv.gate((_c, callNo) => (callNo === 2 ? gate.promise : undefined));
  const p = h.more();
  await new Promise((r) => setImmediate(r));
  h.update({ ...srv.row(rid(50)), status: 'RESOLVED' });
  gate.resolve();
  await p;
  const row = last().items.find((x) => x.id === rid(50))!;
  assert.equal(row.status, 'RESOLVED');
  assert.equal(last().items.filter((x) => x.id === rid(50)).length, 1);
});

test('update() of an unknown id during a request is ignored', async () => {
  const srv = realServer(250);
  const { h, last } = makeReal(srv);
  await h.refresh();
  const gate = deferred<void>();
  srv.gate((_c, callNo) => (callNo === 2 ? gate.promise : undefined));
  const p = h.more();
  await new Promise((r) => setImmediate(r));
  h.update({ id: 'zzz', createdAt: 1, status: 'RESOLVED' });
  gate.resolve();
  await p;
  assert.ok(!last().items.some((x) => x.id === 'zzz'));
});
