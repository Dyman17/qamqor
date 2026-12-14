import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLoader, isOfflineFailure, type LoadState, type LoaderSnapshot } from './loader.ts';

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const apiErr = (status: number) => Object.assign(new Error('x'), { status, code: 'X' });

function rig(snap: { stored?: { data: string; syncedAt: number } | null; token?: unknown; readGate?: Promise<void>; readThrows?: boolean } = {}) {
  const calls: ReturnType<typeof deferred<string>>[] = [];
  const writes: Array<{ token: unknown; data: string }> = [];
  let reads = 0;
  const seen: LoadState<string>[] = [];
  let scope = 'u|f|';
  const snapshot: LoaderSnapshot<string> = {
    begin: () => (snap.token === undefined ? 'tok' : snap.token),
    write: (token, data) => { writes.push({ token, data }); },
    read: async () => { reads++; if (snap.readGate) await snap.readGate; if (snap.readThrows) throw new Error('boom'); return snap.stored ?? null; },
  };
  const loader = createLoader(() => { const d = deferred<string>(); calls.push(d); return d.promise; }, (s) => seen.push(s), () => scope, snapshot);
  return { loader, calls, writes, seen, reads: () => reads, setScope: (s: string) => { scope = s; } };
}

test('isOfflineFailure: no answer and 5xx are offline; any 4xx is an answer', () => {
  assert.equal(isOfflineFailure(new TypeError('Network request failed')), true);
  assert.equal(isOfflineFailure(apiErr(502)), true);
  assert.equal(isOfflineFailure(apiErr(500)), true);
  for (const s of [400, 401, 403, 404, 409, 429]) assert.equal(isOfflineFailure(apiErr(s)), false, String(s));
  assert.equal(isOfflineFailure(null), true);
});

test('a success writes the snapshot once, with the token captured at the START of the request', async () => {
  const r = rig({ token: 'start-mode' });
  const p = r.loader.reload();
  r.calls[0].resolve('data');
  await p;
  assert.deepEqual(r.writes, [{ token: 'start-mode', data: 'data' }]);
  assert.equal(r.loader.state().snapshot, undefined);
});
test('a null token (no snapshot allowed for this request) writes nothing', async () => {
  const r = rig({ token: null });
  const p = r.loader.reload();
  r.calls[0].resolve('data');
  await p;
  assert.equal(r.writes.length, 0);
});
test('only the newest request writes: an older success and a success after reset write nothing', async () => {
  const r = rig();
  const p1 = r.loader.reload();
  const p2 = r.loader.reload();
  r.calls[0].resolve('old');
  await p1;
  assert.equal(r.writes.length, 0);
  r.calls[1].resolve('new');
  await p2;
  assert.deepEqual(r.writes.map((w) => w.data), ['new']);
  const p3 = r.loader.reload();
  r.loader.reset(); // farm / user changed while the request was running
  r.calls[2].resolve('late response of the previous farm');
  await p3;
  assert.deepEqual(r.writes.map((w) => w.data), ['new']);
});
test('a snapshot that fails to write never fails the load', async () => {
  const calls: ReturnType<typeof deferred<string>>[] = [];
  const loader = createLoader(() => { const d = deferred<string>(); calls.push(d); return d.promise; }, () => {}, () => '', {
    begin: () => 'x', write: () => { throw new Error('disk'); }, read: async () => null,
  });
  const p = loader.reload();
  calls[0].resolve('ok');
  await p;
  assert.deepEqual([loader.state().data, loader.state().failed], ['ok', false]);
});

test('offline with nothing live: the snapshot is shown, marked, and the failure stays visible', async () => {
  const r = rig({ stored: { data: 'cached', syncedAt: 42 } });
  const p = r.loader.reload();
  r.calls[0].reject(new TypeError('offline'));
  await p;
  const s = r.loader.state();
  assert.equal(s.data, 'cached');
  assert.deepEqual(s.snapshot, { syncedAt: 42 });
  assert.equal(s.failed, true);
  assert.ok(s.failure);
  assert.equal(s.loading, false);
});
test('a refused request (401/403/404) and a 4xx never show the snapshot', async () => {
  for (const status of [401, 403, 404, 429]) {
    const r = rig({ stored: { data: 'cached', syncedAt: 42 } });
    const p = r.loader.reload();
    r.calls[0].reject(apiErr(status));
    await p;
    assert.equal(r.loader.state().data, null, String(status));
    assert.equal(r.reads(), 0);
  }
});
test('no snapshot stored, or reading it throws: the plain failure', async () => {
  for (const o of [{ stored: null }, { readThrows: true }]) {
    const r = rig(o);
    const p = r.loader.reload();
    r.calls[0].reject(new TypeError('offline'));
    await p;
    assert.deepEqual([r.loader.state().data, r.loader.state().failed, r.loader.state().snapshot], [null, true, undefined]);
  }
});
test('live data already on screen is kept on a failure; the snapshot is not read and does not replace it', async () => {
  const r = rig({ stored: { data: 'cached', syncedAt: 42 } });
  const p1 = r.loader.reload();
  r.calls[0].resolve('live');
  await p1;
  const p2 = r.loader.reload();
  r.calls[1].reject(new TypeError('offline'));
  await p2;
  assert.equal(r.loader.state().data, 'live');
  assert.equal(r.loader.state().snapshot, undefined);
  assert.equal(r.reads(), 0);
});
test('a later success replaces the snapshot and drops the mark', async () => {
  const r = rig({ stored: { data: 'cached', syncedAt: 42 } });
  const p1 = r.loader.reload();
  r.calls[0].reject(new TypeError('offline'));
  await p1;
  assert.ok(r.loader.state().snapshot);
  const p2 = r.loader.reload();
  assert.ok(r.loader.state().snapshot, 'still marked while the new request runs');
  r.calls[1].resolve('fresh');
  await p2;
  assert.equal(r.loader.state().data, 'fresh');
  assert.equal(r.loader.state().snapshot, undefined);
  const p3 = r.loader.reload();
  r.calls[2].reject(new TypeError('offline'));
  await p3;
  assert.equal(r.loader.state().data, 'fresh', 'fresh data is not swapped for an older snapshot');
});
test('the snapshot read finishing after a reset or a newer request is dropped (another farm must not see it)', async () => {
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  const r = rig({ stored: { data: 'cached of the old farm', syncedAt: 1 }, readGate: gate });
  const p = r.loader.reload();
  r.calls[0].reject(new TypeError('offline'));
  await new Promise((x) => setImmediate(x));
  r.loader.reset();
  r.setScope('u|other|');
  open();
  await p;
  assert.equal(r.loader.state().data, null);
  assert.equal(r.loader.state().snapshot, undefined);
  assert.equal(r.loader.state().loading, true);
});
test('reset forgets a shown snapshot', async () => {
  const r = rig({ stored: { data: 'cached', syncedAt: 42 } });
  const p = r.loader.reload();
  r.calls[0].reject(new TypeError('offline'));
  await p;
  r.loader.reset();
  assert.deepEqual(r.loader.state(), { data: null, failure: null, failed: false, loading: true });
});
