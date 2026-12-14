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
