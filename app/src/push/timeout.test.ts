import test from 'node:test';
import assert from 'node:assert/strict';
import { withTimeout } from './timeout.ts';

test('withTimeout: a fast answer wins', async () => {
  assert.equal(await withTimeout(Promise.resolve('a'), 1000, 'late'), 'a');
});
test('withTimeout: a call that never answers gives the fallback', async () => {
  assert.equal(await withTimeout(new Promise<string>(() => {}), 20, 'late'), 'late');
});
test('withTimeout: the late answer and a late rejection after the timeout change nothing', async () => {
  let later!: (v: string) => void;
  assert.equal(await withTimeout(new Promise<string>((r) => { later = r; }), 10, 'late'), 'late');
  later('x');
  let fail!: (e: Error) => void;
  assert.equal(await withTimeout(new Promise<string>((_, j) => { fail = j; }), 10, 'late'), 'late');
  fail(new Error('boom'));
  await new Promise((r) => setTimeout(r, 10));
});
test('withTimeout: a rejection before the timeout is passed on', async () => {
  await assert.rejects(withTimeout(Promise.reject(new Error('boom')), 1000, 'late'), /boom/);
});
