import assert from 'node:assert/strict';
import { test } from 'node:test';
import { placeAllowed, type PlaceLive } from './placeGuard.ts';

const live: PlaceLive = { farmId: 'f1', isOwner: true, dataMode: 'MANUAL', animals: [{ id: 'a1', isDemo: true }, { id: 'a2', isDemo: false }] };
test('allowed: demo animal in the current list, owner, confirmed MANUAL, same farm', () => assert.equal(placeAllowed(live, 'a1', 'f1'), true));
test('the animal is gone from the list', () => assert.equal(placeAllowed({ ...live, animals: [] }, 'a1', 'f1'), false));
test('the list is not loaded (scope changed)', () => assert.equal(placeAllowed({ ...live, animals: null }, 'a1', 'f1'), false));
test('a real (not demo) animal', () => assert.equal(placeAllowed(live, 'a2', 'f1'), false));
test('not an owner any more', () => assert.equal(placeAllowed({ ...live, isOwner: false }, 'a1', 'f1'), false));
test('the mode is not confirmed or not MANUAL', () => {
  assert.equal(placeAllowed({ ...live, dataMode: null }, 'a1', 'f1'), false);
  assert.equal(placeAllowed({ ...live, dataMode: 'REAL' }, 'a1', 'f1'), false);
  assert.equal(placeAllowed({ ...live, dataMode: 'AUTO' }, 'a1', 'f1'), false);
});
test('another farm than the gesture started in', () => {
  assert.equal(placeAllowed({ ...live, farmId: 'f2' }, 'a1', 'f1'), false);
  assert.equal(placeAllowed({ ...live, farmId: null }, 'a1', null), false);
});
