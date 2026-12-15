import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDraftStore, draftKey, draftStatus, isEmptyDraft, parseDraft, type Draft, type KV } from './draft.ts';

const D: Draft = { v: 1, penId: 'pen-1', name: 'Загон', points: [[51.6, 43.9], [51.61, 43.9], [51.61, 43.91]], base: { editToken: 't1', ring: [[51.6, 43.9], [51.61, 43.9], [51.61, 43.91]] }, operationId: null, savedAt: 1000 };
const mem = (): KV & { data: Map<string, string>; failing: boolean } => {
  const data = new Map<string, string>();
  const o = {
    data,
    failing: false,
    async get(k: string) { if (o.failing) throw new Error('disk'); return data.get(k) ?? null; },
    async set(k: string, v: string) { if (o.failing) throw new Error('disk'); data.set(k, v); },
    async remove(k: string) { if (o.failing) throw new Error('disk'); data.delete(k); },
  };
  return o;
};

test('draft: keys are per account, farm and pen; a new pen has its own', () => {
  assert.notEqual(draftKey('u1', 'f1', 'p1'), draftKey('u2', 'f1', 'p1'));
  assert.notEqual(draftKey('u1', 'f1', 'p1'), draftKey('u1', 'f2', 'p1'));
  assert.notEqual(draftKey('u1', 'f1', 'p1'), draftKey('u1', 'f1', null));
});

test('draft: it comes back whole after a restart (written, read by a new store)', async () => {
  const kv = mem();
  assert.equal(await createDraftStore(kv, 'u', 'f').save({ ...D, operationId: 'op-1' }), true);
  const again = await createDraftStore(kv, 'u', 'f').load('pen-1');
  assert.deepEqual(again, { ...D, operationId: 'op-1' });
  assert.equal(await createDraftStore(kv, 'other', 'f').load('pen-1'), null, 'another account never sees it');
});

test('draft: a damaged or foreign record is dropped, not half-used', () => {
  for (const bad of [null, '', 'x', '[]', '{"v":2}', JSON.stringify({ ...D, v: 2 }), JSON.stringify({ ...D, points: [[1, 2, 3]] }), JSON.stringify({ ...D, points: [[200, 0]] }), JSON.stringify({ ...D, base: null }), JSON.stringify({ ...D, savedAt: 'x' }), JSON.stringify({ ...D, name: 5 })]) {
    assert.equal(parseDraft(bad as string | null), null, String(bad));
  }
});

test('draft: an empty draft is removed instead of written; a save in flight keeps it', async () => {
  const kv = mem();
  const s = createDraftStore(kv, 'u', 'f');
  await s.save(D);
  assert.equal(kv.data.size, 1);
  await s.save({ ...D, points: [], name: '  ' });
  assert.equal(kv.data.size, 0);
  assert.equal(isEmptyDraft({ ...D, points: [], name: '', operationId: 'op' }), false);
});

test('draft: a failing disk never throws: load null, save false', async () => {
  const kv = mem();
  kv.failing = true;
  const s = createDraftStore(kv, 'u', 'f');
  assert.equal(await s.load('pen-1'), null);
  assert.equal(await s.save(D), false);
  await s.clear('pen-1');
});

test('draft: stale when the server token differs or is unknown; same only on an equal token', () => {
  assert.equal(draftStatus(D, 't1'), 'same');
  assert.equal(draftStatus(D, 't2'), 'stale');
  assert.equal(draftStatus(D, null), 'stale');
  assert.equal(draftStatus(D, undefined), 'stale', 'an old server without a token: no proof the pen is unchanged');
  assert.equal(draftStatus({ ...D, penId: null }, 'x'), 'new');
});
