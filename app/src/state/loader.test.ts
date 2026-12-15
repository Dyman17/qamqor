import test from 'node:test';
import assert from 'node:assert/strict';
import { createLoader, type LoadState } from './loader.ts';

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
function setup() {
  const calls: ReturnType<typeof deferred<string>>[] = [];
  const seen: LoadState<string>[] = [];
  const loader = createLoader(() => { const d = deferred<string>(); calls.push(d); return d.promise; }, (s) => seen.push(s));
  return { loader, calls, seen };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test('starts loading with no data', () => {
  const { loader } = setup();
  assert.deepEqual(loader.state(), { data: null, failure: null, failed: false, loading: true });
});

test('an older success arriving after a newer one does not replace it', async () => {
  const { loader, calls } = setup();
  const p1 = loader.reload();
  const p2 = loader.reload();
  calls[1].resolve('new');
  await p2;
  calls[0].resolve('old');
  await p1;
  assert.equal(loader.state().data, 'new');
  assert.equal(loader.state().loading, false);
});

test('an older completion while the newer is still running neither sets data nor clears loading', async () => {
  const { loader, calls } = setup();
  const p1 = loader.reload();
  const p2 = loader.reload();
  calls[0].resolve('old');
  await p1;
  assert.equal(loader.state().data, null);
  assert.equal(loader.state().loading, true);
  calls[1].resolve('new');
  await p2;
  assert.deepEqual([loader.state().data, loader.state().loading], ['new', false]);
});

test('an older FAILURE after a newer success does not mark the screen failed', async () => {
  const { loader, calls } = setup();
  const p1 = loader.reload();
  const p2 = loader.reload();
  calls[1].resolve('new');
  await p2;
  calls[0].reject(new Error('late'));
  await p1;
  assert.deepEqual([loader.state().data, loader.state().failed, loader.state().failure], ['new', false, null]);
});

test('an older success after a newer FAILURE does not hide the failure behind old data', async () => {
  const { loader, calls } = setup();
  const p1 = loader.reload();
  const p2 = loader.reload();
  calls[1].reject(new Error('boom'));
  await p2;
  calls[0].resolve('old');
  await p1;
  assert.equal(loader.state().failed, true);
  assert.equal(loader.state().data, null);
  assert.equal(loader.state().loading, false);
});

test('a refresh keeps the previous data while loading, and a failed refresh keeps it with failed = true', async () => {
  const { loader, calls } = setup();
  const p1 = loader.reload();
  calls[0].resolve('v1');
  await p1;
  const p2 = loader.reload();
  assert.deepEqual([loader.state().data, loader.state().loading], ['v1', true]);
  calls[1].reject(new Error('x'));
  await p2;
  assert.deepEqual([loader.state().data, loader.state().failed, loader.state().loading], ['v1', true, false]);
});

test('a retry after a failure clears the failure only when it succeeds', async () => {
  const { loader, calls } = setup();
  const p1 = loader.reload();
  calls[0].reject(new Error('x'));
  await p1;
  const p2 = loader.reload();
  assert.equal(loader.state().failed, true); // still failed while the retry runs
  calls[1].resolve('ok');
  await p2;
  assert.deepEqual([loader.state().failed, loader.state().failure, loader.state().data], [false, null, 'ok']);
});

test('after dispose nothing changes (unmounted screen)', async () => {
  const { loader, calls, seen } = setup();
  const p = loader.reload();
  const count = seen.length;
  loader.dispose();
  calls[0].resolve('x');
  await p;
  await tick();
  assert.equal(seen.length, count);
  assert.equal(loader.state().data, null);
});

test('three overlapping reloads resolving 2,3,1: only the third wins', async () => {
  const { loader, calls } = setup();
  const ps = [loader.reload(), loader.reload(), loader.reload()];
  calls[1].resolve('two');
  calls[2].resolve('three');
  calls[0].resolve('one');
  await Promise.all(ps);
  assert.equal(loader.state().data, 'three');
  assert.equal(loader.state().loading, false);
});

test('reset drops the data and a request in flight (account / farm / entity changed)', async () => {
  const states: { data: string | null; loading: boolean }[] = [];
  let release: (v: string) => void = () => {};
  const loader = createLoader<string>(() => new Promise<string>((r) => (release = r)), (s) => states.push({ data: s.data, loading: s.loading }));
  const p = loader.reload();
  loader.reset();
  release('cow 1'); // the answer of the old scope
  await p;
  assert.equal(loader.state().data, null, 'the late answer of the old scope is ignored');
  assert.equal(loader.state().loading, true);
});

test('reset forgets data that was already loaded', async () => {
  const loader = createLoader<string>(async () => 'cow 1', () => {});
  await loader.reload();
  assert.equal(loader.state().data, 'cow 1');
  loader.reset();
  assert.equal(loader.state().data, null);
});

test('scope: account, farm and entity id all change it', async () => {
  const { loadScope } = await import('./loader.ts');
  const base = loadScope('u1', 'f1', 'a1');
  assert.notEqual(base, loadScope('u2', 'f1', 'a1'));
  assert.notEqual(base, loadScope('u1', 'f2', 'a1'));
  assert.notEqual(base, loadScope('u1', 'f1', 'a2'));
  assert.equal(base, loadScope('u1', 'f1', 'a1'));
  assert.notEqual(loadScope('u1', null, null), loadScope(null, 'u1', null));
});

test('a completion is tagged with the scope captured when its request started, not the current one', async () => {
  let scope = 'u1|f1|a1';
  const tags: string[] = [];
  let release: (v: string) => void = () => {};
  const loader = createLoader<string>(() => new Promise<string>((r) => (release = r)), (_s, tag) => tags.push(tag), () => scope);
  const p = loader.reload();
  scope = 'u1|f1|a2'; // the screen re-rendered for another animal; the effect (reset) has not run yet
  release('cow of a1');
  await p;
  assert.equal(tags[tags.length - 1], 'u1|f1|a1', 'the data stays labelled with the animal it was loaded for');
});

test('okAt is the time of the last success; failedSince the first failure after it, kept while failures go on and cleared by a success', async () => {
  let t = 1000;
  const calls: ReturnType<typeof deferred<string>>[] = [];
  const loader = createLoader(() => { const d = deferred<string>(); calls.push(d); return d.promise; }, () => {}, () => '', undefined, () => t);
  assert.equal(loader.state().okAt, undefined, 'nothing known before the first answer');
  const p1 = loader.reload();
  calls[0].resolve('a');
  await p1;
  assert.deepEqual([loader.state().okAt, loader.state().failedSince], [1000, null]);
  t = 5000;
  const p2 = loader.reload();
  calls[1].reject(new Error('down'));
  await p2;
  assert.deepEqual([loader.state().okAt, loader.state().failedSince, loader.state().data], [1000, 5000, 'a'], 'the old data stays, marked by its own time');
  t = 9000;
  const p3 = loader.reload();
  calls[2].reject(new Error('down'));
  await p3;
  assert.equal(loader.state().failedSince, 5000, 'the first failure of the streak');
  t = 12000;
  const p4 = loader.reload();
  calls[3].resolve('b');
  await p4;
  assert.deepEqual([loader.state().okAt, loader.state().failedSince], [12000, null]);
  loader.reset();
  assert.deepEqual([loader.state().okAt, loader.state().failedSince], [undefined, undefined], 'another scope starts without a time');
});

test('a quiet (background) reload never turns loading on, and still records data and failure', async () => {
  const seen: boolean[] = [];
  let next: ReturnType<typeof deferred<string>> | null = null;
  const loader = createLoader(() => { next = deferred<string>(); return next.promise; }, (s) => seen.push(s.loading), () => '');
  const p1 = loader.reload();
  next!.resolve('a');
  await p1;
  seen.length = 0;
  const p2 = loader.reload({ quiet: true });
  assert.equal(loader.state().loading, false, 'no spinner while a background refresh runs');
  next!.reject(new Error('down'));
  await p2;
  assert.deepEqual([loader.state().failed, loader.state().data], [true, 'a']);
  assert.ok(!seen.includes(true), 'loading was never true during the quiet reload');
});
