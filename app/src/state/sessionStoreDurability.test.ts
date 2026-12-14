import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionStore, KEYS, type KV, type StoredSession } from './sessionStore.ts';

// in-memory port; per-key failure switches for reads, writes and removals; a transient read error can fail the first N reads
function mem(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const failGet = new Map<string, number>(); // key -> number of reads that still fail (Infinity = always)
  const failSet = new Set<string>();
  const failRemove = new Set<string>();
  const removed: string[] = [];
  const kv: KV = {
    async get(k) {
      const n = failGet.get(k) ?? 0;
      if (n > 0) {
        failGet.set(k, n - 1);
        throw new Error('read error');
      }
      return data.get(k) ?? null;
    },
    async set(k, v) {
      if (failSet.has(k)) throw new Error('write error');
      data.set(k, v);
    },
    async remove(k) {
      if (failRemove.has(k)) throw new Error('remove error');
      removed.push(k);
      data.delete(k);
    },
  };
  return { kv, data, failGet, failSet, failRemove, removed };
}
const delay = async () => {};
const mk = (secure: ReturnType<typeof mem> | null, plain: ReturnType<typeof mem>) => createSessionStore({ secure: secure?.kv ?? null, plain: plain.kv, delay });

const A: StoredSession = {
  token: 'jwt-a',
  user: { id: 'u1', email: 'a@b.kz', fullName: 'A', phone: null },
  memberships: [{ farmId: 'f1', farmName: 'Ферма', role: 'OWNER' }],
  farmId: 'f1',
};
const legacyRaw = JSON.stringify(A);

// ---- H4: sign-out must survive a restart --------------------------------------------------------

test('H4: every deletion fails: the signed-out marker keeps the restart signed out', async () => {
  const secure = mem();
  const plain = mem();
  assert.equal(await mk(secure, plain).save(A), true);
  secure.failRemove.add(KEYS.token).add(KEYS.bind);
  plain.failRemove.add(KEYS.snapshot).add(KEYS.legacy);
  const r = await mk(secure, plain).clear();
  assert.deepEqual([r.complete, r.marked, r.durable], [false, true, true]);
  assert.ok(secure.data.has(KEYS.token)); // the token is still there, as the test wanted
  assert.equal(await mk(secure, plain).load(), null);
  assert.deepEqual((await mk(secure, plain).loadResult()).status, 'none');
});

test('H4: only the legacy copy cannot be deleted: the next start does not migrate it back', async () => {
  const secure = mem();
  const plain = mem({ [KEYS.legacy]: legacyRaw });
  plain.failRemove.add(KEYS.legacy);
  const store = mk(secure, plain);
  assert.equal((await store.clear()).complete, false);
  const restart = mk(secure, plain);
  assert.equal(await restart.load(), null);
  assert.equal(secure.data.has(KEYS.token), false); // nothing was migrated into the keystore either
});

test('H4: a failed removal is retried before the user is told anything', async () => {
  const secure = mem();
  const plain = mem();
  await mk(secure, plain).save(A);
  let fails = 2;
  const flaky: KV = { ...secure.kv, remove: async (k) => { if (k === KEYS.token && fails-- > 0) throw new Error('busy'); return secure.kv.remove(k); } };
  const r = await createSessionStore({ secure: flaky, plain: plain.kv, delay }).clear();
  assert.equal(r.complete, true);
  assert.equal(secure.data.has(KEYS.token), false);
});

test('H4: nothing durable can be written: reported as not durable, and a retry works once storage recovers', async () => {
  const secure = mem();
  const plain = mem();
  await mk(secure, plain).save(A);
  for (const k of [KEYS.signedOut]) { secure.failSet.add(k); plain.failSet.add(k); }
  secure.failRemove.add(KEYS.token);
  const store = mk(secure, plain);
  const r = await store.clear();
  assert.deepEqual([r.complete, r.marked, r.durable], [false, false, false]);
  secure.failSet.clear();
  secure.failRemove.clear();
  const again = await store.clear();
  assert.equal(again.durable, true);
  assert.equal(await mk(secure, plain).load(), null);
});

test('H4: a new sign-in clears the marker only after its own save succeeded', async () => {
  const secure = mem();
  const plain = mem();
  await mk(secure, plain).clear();
  assert.ok(plain.data.has(KEYS.signedOut));
  // the save fails (token cannot be written): the marker must stay, so a restart is still signed out
  secure.failSet.add(KEYS.token);
  assert.equal(await mk(secure, plain).save(A), false);
  assert.ok(plain.data.has(KEYS.signedOut));
  assert.equal(await mk(secure, plain).load(), null);
  // the save succeeds: marker gone, session restored
  secure.failSet.clear();
  const store = mk(secure, plain);
  assert.equal(await store.save(A), true);
  assert.equal(plain.data.has(KEYS.signedOut), false);
  assert.equal(secure.data.has(KEYS.signedOut), false);
  assert.deepEqual(await mk(secure, plain).load(), A);
});

test('H4: if the marker cannot be removed after a login, save reports false (the restart would be signed out)', async () => {
  const secure = mem();
  const plain = mem();
  await mk(secure, plain).clear();
  plain.failRemove.add(KEYS.signedOut);
  assert.equal(await mk(secure, plain).save(A), false);
});

test('H4 web: signed-out marker also guards the single plaintext key', async () => {
  const plain = mem();
  const store = mk(null, plain);
  await store.save(A);
  plain.failRemove.add(KEYS.legacy);
  const r = await store.clear();
  assert.equal(r.durable, true);
  assert.equal(await mk(null, plain).load(), null);
  plain.failRemove.clear();
  assert.equal(await mk(null, plain).save(A), true);
  assert.deepEqual(await mk(null, plain).load(), A);
});

// ---- M5: a read error is not "missing" ------------------------------------------------------------

test('M5: a transient read error of the token, snapshot or binding does not delete a valid session', async () => {
  for (const [where, key] of [['secure', KEYS.token], ['plain', KEYS.snapshot], ['secure', KEYS.bind]] as const) {
    const secure = mem();
    const plain = mem();
    await mk(secure, plain).save(A);
    (where === 'secure' ? secure : plain).failGet.set(key, 2); // two failures, the third read works: retried inside load()
    assert.deepEqual(await mk(secure, plain).load(), A, `${where}:${key} transient`);
  }
});

test('M5: a persistent read error gives `unreadable` and leaves the stored session untouched', async () => {
  for (const [where, key] of [['secure', KEYS.token], ['plain', KEYS.snapshot], ['secure', KEYS.bind]] as const) {
    const secure = mem();
    const plain = mem();
    await mk(secure, plain).save(A);
    const before = JSON.stringify([...secure.data, ...plain.data]);
    secure.removed.length = 0;
    plain.removed.length = 0;
    (where === 'secure' ? secure : plain).failGet.set(key, Infinity);
    const r = await mk(secure, plain).loadResult();
    assert.equal(r.status, 'unreadable', `${where}:${key}`);
    assert.deepEqual(secure.removed.concat(plain.removed), [], 'nothing deleted');
    (where === 'secure' ? secure : plain).failGet.clear();
    assert.equal(JSON.stringify([...secure.data, ...plain.data]), before);
    assert.deepEqual(await mk(secure, plain).load(), A); // and it comes back when the store works again
  }
});

test('M5: confirmed missing / corrupt / mismatched is still cleaned up', async () => {
  const secure = mem({ [KEYS.token]: 'tok', [KEYS.bind]: 'x' });
  const plain = mem({ [KEYS.snapshot]: JSON.stringify({ user: A.user, memberships: [], farmId: null, bind: 'y' }) }); // ids disagree
  assert.equal((await mk(secure, plain).loadResult()).status, 'none');
  assert.equal(secure.data.has(KEYS.token), false);
  assert.equal(plain.data.has(KEYS.snapshot), false);
});

test('M5: an unreadable legacy copy is not "no session"', async () => {
  const secure = mem();
  const plain = mem({ [KEYS.legacy]: legacyRaw });
  plain.failGet.set(KEYS.legacy, Infinity);
  assert.equal((await mk(secure, plain).loadResult()).status, 'unreadable');
  assert.ok(plain.data.has(KEYS.legacy));
});

// ---- M6: plaintext leftovers --------------------------------------------------------------------

test('M6: a valid native session finishes deleting the legacy copy on a later start', async () => {
  const secure = mem();
  const plain = mem();
  await mk(secure, plain).save(A);
  plain.data.set(KEYS.legacy, legacyRaw); // an earlier deletion had failed
  assert.deepEqual(await mk(secure, plain).load(), A);
  assert.equal(plain.data.has(KEYS.legacy), false);
});

test('M6: legacyChecked is set only after the deletion succeeded: a later save retries it', async () => {
  const secure = mem();
  const plain = mem({ [KEYS.legacy]: legacyRaw });
  plain.failRemove.add(KEYS.legacy);
  const store = mk(secure, plain);
  assert.deepEqual(await store.load(), A); // migrated, deletion failed
  assert.ok(plain.data.has(KEYS.legacy));
  plain.failRemove.clear();
  assert.equal(await store.save({ ...A, farmId: 'f2' }), true);
  assert.equal(plain.data.has(KEYS.legacy), false);
});

// ---- unbound v2 records ---------------------------------------------------------------------------

test('unbound v2 record: reported as unbound, bind() makes it bound, a second bind is a no-op', async () => {
  const secure = mem({ [KEYS.token]: A.token });
  const plain = mem({ [KEYS.snapshot]: JSON.stringify({ user: A.user, memberships: A.memberships, farmId: 'f1' }) });
  const store = mk(secure, plain);
  const r = await store.loadResult();
  assert.equal(r.status === 'session' && r.unbound, true);
  assert.equal(await store.bind(A), true);
  const again = await mk(secure, plain).loadResult();
  assert.equal(again.status === 'session' && again.unbound, false);
  assert.ok(secure.data.has(KEYS.bind));
  assert.equal(await store.bind(A), true);
});

test('migrated legacy sessions are written bound', async () => {
  const secure = mem();
  const plain = mem({ [KEYS.legacy]: legacyRaw });
  await mk(secure, plain).load();
  const again = await mk(secure, plain).loadResult();
  assert.equal(again.status === 'session' && again.unbound, false);
});
