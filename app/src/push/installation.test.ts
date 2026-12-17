import test from 'node:test';
import assert from 'node:assert/strict';
import { isIdTaken, putWithFreshId } from './installation.ts';

const taken = () => Object.assign(new Error('taken'), { status: 409, code: 'INSTALLATION_ID_TAKEN' });

test('isIdTaken: only a 409 with the INSTALLATION_ID_TAKEN code', () => {
  assert.equal(isIdTaken(taken()), true);
  assert.equal(isIdTaken({ status: 409, code: 'CONFLICT' }), false);
  assert.equal(isIdTaken({ status: 500, code: 'INSTALLATION_ID_TAKEN' }), false);
  assert.equal(isIdTaken(new Error('network')), false);
  assert.equal(isIdTaken(null), false);
});

test('an id that works is used as it is, no new id is made', async () => {
  let rotated = 0;
  const r = await putWithFreshId('old', async (id) => id + '!', async () => (rotated++, 'new'));
  assert.deepEqual(r, { result: 'old!', id: 'old' });
  assert.equal(rotated, 0);
});

test('a taken id: a new one is made once and the registration repeated with it', async () => {
  const seen: string[] = [];
  const r = await putWithFreshId(
    'old',
    async (id) => {
      seen.push(id);
      if (id === 'old') throw taken();
      return 'ok';
    },
    async () => 'new',
  );
  assert.deepEqual(r, { result: 'ok', id: 'new' });
  assert.deepEqual(seen, ['old', 'new']);
});

test('a taken id again on the retry: the error goes to the caller, no loop', async () => {
  let puts = 0;
  let rotated = 0;
  await assert.rejects(
    putWithFreshId('old', async () => (puts++, Promise.reject(taken())), async () => (rotated++, 'new')),
    (e) => isIdTaken(e),
  );
  assert.equal(puts, 2);
  assert.equal(rotated, 1);
});

test('any other error is not retried', async () => {
  let puts = 0;
  await assert.rejects(putWithFreshId('old', async () => (puts++, Promise.reject(new Error('offline'))), async () => 'new'), /offline/);
  assert.equal(puts, 1);
});
