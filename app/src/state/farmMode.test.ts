import test from 'node:test';
import assert from 'node:assert/strict';
import { bannerFor, confirmedMode, createFarmMode } from './farmMode.ts';

const mode = (m: ReturnType<typeof createFarmMode>) => confirmedMode(m.get());

test('starts unconfirmed: loading is not REAL', () => {
  const m = createFarmMode();
  assert.deepEqual(m.get(), { kind: 'loading' });
  assert.equal(mode(m), null);
});

test('a first read that fails is an error, never REAL', () => {
  const m = createFarmMode();
  const w = m.begin('read');
  assert.equal(w.fail(), true);
  assert.deepEqual(m.get(), { kind: 'error' });
  assert.equal(mode(m), null);
  // retry succeeds
  assert.equal(m.begin('read').commit('REAL'), true);
  assert.equal(mode(m), 'REAL');
});

test('a failed refresh keeps the confirmed mode', () => {
  const m = createFarmMode();
  m.begin('read').commit('AUTO');
  m.begin('read').fail();
  assert.equal(mode(m), 'AUTO');
});

test('late success of farm A after a switch to B does not write', () => {
  const m = createFarmMode();
  const a = m.begin('read');
  m.reset(); // switch to B
  assert.equal(a.commit('AUTO'), false);
  assert.deepEqual(m.get(), { kind: 'loading' });
});

test('late failure of farm A after a switch to B does not turn B into an error', () => {
  const m = createFarmMode();
  const a = m.begin('read');
  m.reset();
  assert.equal(a.fail(), false);
  assert.deepEqual(m.get(), { kind: 'loading' });
});

test('A -> B -> A: the old answer of A cannot overwrite the new one', () => {
  const m = createFarmMode();
  const oldA = m.begin('read');
  m.reset(); // B
  m.reset(); // A again
  const newA = m.begin('read');
  assert.equal(newA.commit('REAL'), true);
  assert.equal(oldA.commit('AUTO'), false);
  assert.equal(mode(m), 'REAL');
});

test('A -> B -> A: an old simulation mutation cannot write either', () => {
  const m = createFarmMode();
  const oldMut = m.begin('mutation');
  m.reset();
  m.reset();
  m.begin('read').commit('MANUAL');
  assert.equal(oldMut.commit('AUTO'), false);
  assert.equal(mode(m), 'MANUAL');
});

test('logout then login of another user: nothing from the previous session writes', () => {
  const m = createFarmMode();
  m.begin('read').commit('AUTO');
  const poll = m.begin('read');
  const mut = m.begin('mutation');
  m.reset(); // sign-out
  m.reset(); // sign-in
  assert.equal(poll.commit('AUTO'), false);
  assert.equal(mut.fail(), false);
  assert.deepEqual(m.get(), { kind: 'loading' });
});

test('a poll that began before a mutation cannot overwrite the mutation result', () => {
  const m = createFarmMode();
  m.begin('read').commit('REAL');
  const poll = m.begin('read');
  const mut = m.begin('mutation');
  assert.equal(mut.commit('MANUAL'), true);
  assert.equal(poll.commit('REAL'), false);
  assert.equal(mode(m), 'MANUAL');
});

test('a poll answering while a mutation is in flight is dropped', () => {
  const m = createFarmMode();
  m.begin('read').commit('REAL');
  const mut = m.begin('mutation');
  const poll = m.begin('read');
  assert.equal(poll.commit('REAL'), false);
  assert.equal(mut.commit('AUTO'), true);
  assert.equal(mode(m), 'AUTO');
});

test('only the newest mutation writes; a failed mutation keeps the mode', () => {
  const m = createFarmMode();
  m.begin('read').commit('REAL');
  const first = m.begin('mutation');
  const second = m.begin('mutation');
  assert.equal(second.commit('MANUAL'), true);
  assert.equal(first.commit('AUTO'), false);
  assert.equal(mode(m), 'MANUAL');
  const third = m.begin('mutation');
  third.fail();
  assert.equal(mode(m), 'MANUAL');
  // a read after the mutations settled works again
  assert.equal(m.begin('read').commit('REAL'), true);
});

test('a ticket answers once', () => {
  const m = createFarmMode();
  const w = m.begin('read');
  assert.equal(w.commit('REAL'), true);
  assert.equal(w.commit('AUTO'), false);
  assert.equal(mode(m), 'REAL');
});

test('banner: unconfirmed is never silent about demo data, confirmed REAL is', () => {
  const loading = { kind: 'loading' } as const;
  assert.equal(bannerFor(loading, true, false), null); // fast load: no flash
  assert.equal(bannerFor(loading, true, true), 'CHECKING');
  assert.equal(bannerFor({ kind: 'error' }, true, false), 'FAILED');
  assert.equal(bannerFor({ kind: 'confirmed', mode: 'REAL' }, true, true), null);
  assert.equal(bannerFor({ kind: 'confirmed', mode: 'AUTO' }, true, false), 'AUTO');
  assert.equal(bannerFor({ kind: 'confirmed', mode: 'MANUAL' }, true, false), 'MANUAL');
  assert.equal(bannerFor({ kind: 'error' }, false, true), null);
});
