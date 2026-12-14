import assert from 'node:assert/strict';
import { test } from 'node:test';
import { restoreKind, writeTarget, type Ident } from './offlineSnapshot.ts';

const id = (over: Partial<Ident> = {}): Ident => ({ userId: 'u', farmId: 'f', mode: 'REAL', ...over });

test('writeTarget: the same account and farm with a confirmed mode is written under that mode', () => {
  assert.deepEqual(writeTarget(id(), id()), { scope: { userId: 'u', farmId: 'f' }, mode: 'REAL' });
});
test('writeTarget: the first load started before the mode was confirmed is written under the mode confirmed by the answer', () => {
  assert.deepEqual(writeTarget(id({ mode: null }), id({ mode: 'MANUAL' })), { scope: { userId: 'u', farmId: 'f' }, mode: 'MANUAL' });
});
test('writeTarget: an unconfirmed mode at the answer is never written (and never becomes REAL)', () => {
  assert.equal(writeTarget(id(), id({ mode: null })), null);
  assert.equal(writeTarget(id({ mode: null }), id({ mode: null })), null);
});
test('writeTarget: a mode that changed under the request, another account or another farm, or no identity: no write', () => {
  assert.equal(writeTarget(id({ mode: 'REAL' }), id({ mode: 'MANUAL' })), null);
  assert.equal(writeTarget(id(), id({ userId: 'u2' })), null);
  assert.equal(writeTarget(id(), id({ farmId: 'f2' })), null);
  assert.equal(writeTarget(id({ userId: null }), id({ userId: null })), null);
  assert.equal(writeTarget(id({ farmId: null }), id({ farmId: null })), null);
});
test('restoreKind: unknown kinds and junk are refused', () => {
  assert.equal(restoreKind('nope' as never, []), null);
  assert.equal(restoreKind('animals', null), null);
  assert.equal(restoreKind('animals', [null]), null);
  assert.equal(restoreKind('animals', [{ id: '', name: 'x' }]), null);
  assert.deepEqual(restoreKind('animals', []), []);
});
