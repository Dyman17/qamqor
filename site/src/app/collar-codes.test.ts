import test from 'node:test';
import assert from 'node:assert/strict';
import { backoffMs, bindingsKey, codeMap } from './collar-codes.ts';

test('codeMap: by device id and by animal, devices without a code are skipped', () => {
  const m = codeMap([{ deviceId: 'C1', code: '48201931', animalId: 'a1' }, { deviceId: 'C2', code: null, animalId: 'a2' }, { deviceId: 'C3', code: '48201933', animalId: null }]);
  assert.equal(m.get('C1'), '48201931');
  assert.equal(m.get('a:a1'), '48201931');
  assert.equal(m.has('C2'), false);
  assert.equal(m.get('C3'), '48201933');
  assert.equal(m.has('a:a2'), false);
});

test('bindingsKey changes when a collar moves to another animal, and only then', () => {
  const a = [{ id: 'a1', collarId: 'C1' }, { id: 'a2', collarId: null }];
  assert.equal(bindingsKey(a), bindingsKey(a.map((x) => ({ ...x }))));
  assert.notEqual(bindingsKey(a), bindingsKey([{ id: 'a1', collarId: null }, { id: 'a2', collarId: 'C1' }]));
  assert.notEqual(bindingsKey(a), bindingsKey([...a, { id: 'a3', collarId: 'C9' }]));
});

test('backoff: 5 s, 15 s, 45 s, then a minute at most', () => {
  assert.deepEqual([1, 2, 3, 4, 9].map(backoffMs), [5000, 15000, 45000, 60000, 60000]);
  assert.equal(backoffMs(0), 5000);
});
