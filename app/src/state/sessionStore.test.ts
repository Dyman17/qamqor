import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionStore, KEYS, MAX_SECURE_BYTES, type KV, type StoredSession } from './sessionStore.ts';

// in-memory key-value port; `fail` makes chosen operations throw like a broken keystore
function mem(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const fail = { get: false, set: false, remove: false, corruptReadBack: false };
  const kv: KV = {
    async get(k) {
      if (fail.get) throw new Error('keystore unreadable');
      return data.get(k) ?? null;
    },
    async set(k, v) {
      if (fail.set) throw new Error('keystore write failed');
      data.set(k, fail.corruptReadBack ? v + 'x' : v);
    },
    async remove(k) {
      if (fail.remove) throw new Error('keystore remove failed');
      data.delete(k);
    },
  };
  return { kv, data, fail };
}

const session: StoredSession = {
  token: 'jwt-token-value',
  user: { id: 'u1', email: 'a@b.kz', fullName: 'A B', phone: null },
  memberships: [{ farmId: 'f1', farmName: 'Ферма', role: 'OWNER' }],
  farmId: 'f1',
};
const legacyRaw = JSON.stringify(session);

test('native save: token goes to secure store, snapshot without token to plain storage', async () => {
  const secure = mem();
  const plain = mem();
  const store = createSessionStore({ secure: secure.kv, plain: plain.kv });
  assert.equal(await store.save(session), true);
  assert.equal(secure.data.get(KEYS.token), session.token);
  const snap = plain.data.get(KEYS.snapshot)!;
  assert.ok(!snap.includes(session.token));
  const parsed = JSON.parse(snap);
  assert.equal(typeof parsed.bind, 'string'); // non-secret binding to the keystore token
  assert.deepEqual({ ...parsed, bind: undefined }, { user: session.user, memberships: session.memberships, farmId: 'f1', bind: undefined });
  assert.equal(plain.data.has(KEYS.legacy), false);
  assert.deepEqual(await store.load(), session);
});

test('migration: legacy AsyncStorage session moves to secure store and the old copy is deleted', async () => {
  const secure = mem();
  const plain = mem({ [KEYS.legacy]: legacyRaw });
  const store = createSessionStore({ secure: secure.kv, plain: plain.kv });
  assert.deepEqual(await store.load(), session);
  assert.equal(secure.data.get(KEYS.token), session.token);
  assert.equal(plain.data.has(KEYS.legacy), false);
  assert.ok(plain.data.has(KEYS.snapshot));
  // second start reads from the new location only
  assert.deepEqual(await createSessionStore({ secure: secure.kv, plain: plain.kv }).load(), session);
});

test('migration: failed secure write keeps the user signed in and keeps the old copy', async () => {
  const secure = mem();
  secure.fail.set = true;
  const plain = mem({ [KEYS.legacy]: legacyRaw });
  const store = createSessionStore({ secure: secure.kv, plain: plain.kv });
  assert.deepEqual(await store.load(), session);
  assert.equal(plain.data.get(KEYS.legacy), legacyRaw);
  // next start, keystore works again: migration completes
  secure.fail.set = false;
  assert.deepEqual(await store.load(), session);
  assert.equal(plain.data.has(KEYS.legacy), false);
  assert.equal(secure.data.get(KEYS.token), session.token);
});

test('migration: a write that reads back differently is not trusted, old copy stays', async () => {
  const secure = mem();
  secure.fail.corruptReadBack = true;
  const plain = mem({ [KEYS.legacy]: legacyRaw });
  const store = createSessionStore({ secure: secure.kv, plain: plain.kv });
  assert.deepEqual(await store.load(), session);
  assert.equal(plain.data.get(KEYS.legacy), legacyRaw);
});

test('migration: failure to delete the old copy does not lose the session', async () => {
  const secure = mem();
  const plain = mem({ [KEYS.legacy]: legacyRaw });
  plain.fail.remove = true;
  const store = createSessionStore({ secure: secure.kv, plain: plain.kv });
  assert.deepEqual(await store.load(), session);
  assert.equal(secure.data.get(KEYS.token), session.token);
});

test('unreadable keystore falls back to the legacy copy instead of logging out', async () => {
  const secure = mem();
  secure.fail.get = true;
  const plain = mem({ [KEYS.legacy]: legacyRaw });
  assert.deepEqual(await createSessionStore({ secure: secure.kv, plain: plain.kv }).load(), session);
});

test('unreadable keystore without legacy copy gives a clean login, no throw', async () => {
  const secure = mem({ [KEYS.token]: 'x' });
  secure.fail.get = true;
  const plain = mem({ [KEYS.snapshot]: JSON.stringify({ user: session.user, memberships: [], farmId: null }) });
  assert.equal(await createSessionStore({ secure: secure.kv, plain: plain.kv }).load(), null);
});

test('token without a usable snapshot gives a clean login and removes the orphan token', async () => {
  for (const snap of [undefined, '{not json', '{"user":1}', 'null']) {
    const secure = mem({ [KEYS.token]: 'tok' });
    const plain = mem(snap === undefined ? {} : { [KEYS.snapshot]: snap });
    assert.equal(await createSessionStore({ secure: secure.kv, plain: plain.kv }).load(), null);
    assert.equal(secure.data.has(KEYS.token), false);
    assert.equal(plain.data.has(KEYS.snapshot), false);
  }
});

test('corrupted legacy value gives a clean login and is removed', async () => {
  for (const raw of ['{broken', '{}', '{"token":5}', '[]']) {
    const secure = mem();
    const plain = mem({ [KEYS.legacy]: raw });
    assert.equal(await createSessionStore({ secure: secure.kv, plain: plain.kv }).load(), null);
    assert.equal(plain.data.has(KEYS.legacy), false);
  }
});

test('nothing stored gives null', async () => {
  assert.equal(await createSessionStore({ secure: mem().kv, plain: mem().kv }).load(), null);
});

test('size limit: an oversized token is not written to the secure store nor to plain storage', async () => {
  const secure = mem();
  const plain = mem();
  const store = createSessionStore({ secure: secure.kv, plain: plain.kv });
  const big = { ...session, token: 'x'.repeat(MAX_SECURE_BYTES + 1) };
  assert.equal(await store.save(big), false);
  assert.equal(secure.data.size, 0);
  assert.ok(![...plain.data.values()].some((v) => v.includes('xxxxxxxx')));
  // multi-byte characters count in bytes
  assert.equal(await store.save({ ...session, token: 'я'.repeat(MAX_SECURE_BYTES / 2 + 1) }), false);
  assert.equal(await store.save({ ...session, token: 'x'.repeat(MAX_SECURE_BYTES) }), true);
});

test('save reports false when the keystore fails, and never throws', async () => {
  const secure = mem();
  secure.fail.set = true;
  const plain = mem();
  const store = createSessionStore({ secure: secure.kv, plain: plain.kv });
  assert.equal(await store.save(session), false);
  assert.equal(plain.data.size, 0);
});

test('a snapshot update does not rewrite the token when it did not change', async () => {
  const secure = mem();
  let tokenWrites = 0;
  const kv: KV = { ...secure.kv, set: async (k, v) => { if (k === KEYS.token) tokenWrites++; return secure.kv.set(k, v); } };
  const store = createSessionStore({ secure: kv, plain: mem().kv });
  await store.save(session);
  await store.save({ ...session, farmId: null });
  assert.equal(tokenWrites, 1);
  await store.save({ ...session, token: 'other' });
  assert.equal(tokenWrites, 2);
});

test('clear removes the token, the snapshot and the legacy copy', async () => {
  const secure = mem({ [KEYS.token]: 't' });
  const plain = mem({ [KEYS.snapshot]: '{}', [KEYS.legacy]: legacyRaw });
  const store = createSessionStore({ secure: secure.kv, plain: plain.kv });
  assert.deepEqual(await store.clear(), { complete: true, marked: true, durable: true });
  assert.deepEqual([...secure.data.keys()], [KEYS.signedOut]); // only the signed-out marker is left
  assert.deepEqual([...plain.data.keys()], [KEYS.signedOut]);
});

test('clear still removes the rest when one store fails, and reports it', async () => {
  const secure = mem({ [KEYS.token]: 't' });
  secure.fail.remove = true;
  const plain = mem({ [KEYS.snapshot]: '{}', [KEYS.legacy]: legacyRaw });
  const store = createSessionStore({ secure: secure.kv, plain: plain.kv });
  const r = await store.clear();
  assert.equal(r.complete, false);
  assert.equal(r.durable, true); // the marker keeps a restart signed out
  assert.equal(plain.data.has(KEYS.snapshot), false);
  assert.equal(plain.data.has(KEYS.legacy), false);
});

test('operations run in order: a clear right after a save leaves nothing behind', async () => {
  const secure = mem();
  const plain = mem();
  const slow: KV = { ...secure.kv, set: async (k, v) => { await new Promise((r) => setTimeout(r, 15)); return secure.kv.set(k, v); } };
  const store = createSessionStore({ secure: slow, plain: plain.kv });
  const a = store.save(session);
  const b = store.clear();
  await Promise.all([a, b]);
  assert.equal(secure.data.has(KEYS.token), false);
  assert.equal(plain.data.has(KEYS.snapshot), false);
  assert.equal(await store.load(), null);
});

test('web: no secure store, the current single-key behaviour', async () => {
  const plain = mem();
  const store = createSessionStore({ secure: null, plain: plain.kv });
  assert.equal(await store.save(session), true);
  assert.equal(plain.data.get(KEYS.legacy), legacyRaw);
  assert.equal(plain.data.has(KEYS.snapshot), false);
  assert.deepEqual(await store.load(), session);
  assert.equal((await store.clear()).durable, true);
  assert.equal(plain.data.has(KEYS.legacy), false);
  assert.equal(await store.load(), null);
});

test('web: corrupted stored value gives a clean login', async () => {
  const plain = mem({ [KEYS.legacy]: '{oops' });
  assert.equal(await createSessionStore({ secure: null, plain: plain.kv }).load(), null);
});

test('plain storage failing on save returns false and does not throw', async () => {
  const plain = mem();
  plain.fail.set = true;
  assert.equal(await createSessionStore({ secure: null, plain: plain.kv }).save(session), false);
  assert.equal(await createSessionStore({ secure: mem().kv, plain: plain.kv }).save(session), false);
});

test('a token that cannot be stored must not leave the previous session behind', async () => {
  const secure = mem();
  const plain = mem();
  const store = createSessionStore({ secure: secure.kv, plain: plain.kv });
  assert.equal(await store.save(session), true);
  const other = { ...session, token: 'y'.repeat(MAX_SECURE_BYTES + 1), user: { ...session.user, id: 'u2' } };
  assert.equal(await store.save(other), false);
  assert.equal(await createSessionStore({ secure: secure.kv, plain: plain.kv }).load(), null);
});

// ---- mixed session after an interrupted save -------------------------------------------------

const userA: StoredSession = session;
const userB: StoredSession = {
  token: 'jwt-token-of-user-b',
  user: { id: 'u2', email: 'b@b.kz', fullName: 'B B', phone: null },
  memberships: [{ farmId: 'f9', farmName: 'Другая', role: 'WORKER' }],
  farmId: 'f9',
};

// both stores share one write counter; after `budget` writes (set or remove) the process "dies": every later call throws
function dying(budget: number) {
  const secure = mem();
  const plain = mem();
  let left = budget;
  const guard = (kv: KV): KV => ({
    get: (k) => kv.get(k),
    async set(k, v) {
      if (left-- <= 0) throw new Error('process died');
      return kv.set(k, v);
    },
    async remove(k) {
      if (left-- <= 0) throw new Error('process died');
      return kv.remove(k);
    },
  });
  return { secure, plain, ports: { secure: guard(secure.kv), plain: guard(plain.kv) } };
}

test('user switch: an interruption at any write never restores a mixed session', async () => {
  for (let budget = 0; budget < 12; budget++) {
    const d = dying(100);
    assert.equal(await createSessionStore(d.ports).save(userA), true);
    // fresh stores over the same data, the second one dies after `budget` writes
    const d2 = dying(budget);
    const secure = d.secure;
    const plain = d.plain;
    const ports = { secure: { ...d2.ports.secure, get: secure.kv.get, set: async (k: string, v: string) => { await d2.ports.secure.set(k, v); await secure.kv.set(k, v); }, remove: async (k: string) => { await d2.ports.secure.remove(k); await secure.kv.remove(k); } }, plain: { ...d2.ports.plain, get: plain.kv.get, set: async (k: string, v: string) => { await d2.ports.plain.set(k, v); await plain.kv.set(k, v); }, remove: async (k: string) => { await d2.ports.plain.remove(k); await plain.kv.remove(k); } } };
    const store = createSessionStore(ports);
    await store.load();
    await store.save(userB);
    const restored = await createSessionStore({ secure: secure.kv, plain: plain.kv }).load();
    assert.ok(
      restored === null || (restored.token === userA.token && restored.user.id === 'u1') || (restored.token === userB.token && restored.user.id === 'u2'),
      `budget ${budget}: mixed session ${JSON.stringify(restored && { t: restored.token, u: restored.user.id })}`,
    );
    if (restored) assert.deepEqual(restored, restored.user.id === 'u1' ? userA : userB);
  }
});

test('user switch: the snapshot write failing leaves null or the old user, never the new token with the old snapshot', async () => {
  const secure = mem();
  const plain = mem();
  const store = createSessionStore({ secure: secure.kv, plain: plain.kv });
  assert.equal(await store.save(userA), true);
  plain.fail.set = true;
  assert.equal(await store.save(userB), false);
  plain.fail.set = false;
  const restored = await createSessionStore({ secure: secure.kv, plain: plain.kv }).load();
  assert.ok(restored === null || restored.user.id === 'u1');
  if (restored) assert.equal(restored.token, userA.token);
});

test('a farm change for the same user keeps the session, also when the snapshot write fails', async () => {
  const secure = mem();
  const plain = mem();
  const store = createSessionStore({ secure: secure.kv, plain: plain.kv });
  assert.equal(await store.save(userA), true);
  assert.equal(await store.save({ ...userA, farmId: 'f2' }), true);
  assert.deepEqual(await createSessionStore({ secure: secure.kv, plain: plain.kv }).load(), { ...userA, farmId: 'f2' });
  plain.fail.set = true;
  assert.equal(await store.save({ ...userA, farmId: 'f3' }), false);
  plain.fail.set = false;
  assert.deepEqual(await createSessionStore({ secure: secure.kv, plain: plain.kv }).load(), { ...userA, farmId: 'f2' });
  // after a restart (new store instance) a farm change also keeps the session
  const again = createSessionStore({ secure: secure.kv, plain: plain.kv });
  await again.load();
  assert.equal(await again.save({ ...userA, farmId: 'f4' }), true);
  assert.deepEqual(await createSessionStore({ secure: secure.kv, plain: plain.kv }).load(), { ...userA, farmId: 'f4' });
});

test('a session stored in the older v2 format (no binding) still loads, and switching user from it is safe', async () => {
  const secure = mem({ [KEYS.token]: userA.token });
  const plain = mem({ [KEYS.snapshot]: JSON.stringify({ user: userA.user, memberships: userA.memberships, farmId: 'f1' }) });
  const store = createSessionStore({ secure: secure.kv, plain: plain.kv });
  assert.deepEqual(await store.load(), userA);
  assert.equal(await store.save({ ...userA, farmId: 'f2' }), true);
  assert.deepEqual(await createSessionStore({ secure: secure.kv, plain: plain.kv }).load(), { ...userA, farmId: 'f2' });
  assert.equal(await store.save(userB), true);
  assert.deepEqual(await createSessionStore({ secure: secure.kv, plain: plain.kv }).load(), userB);
});

test('the plain snapshot never holds the token or a reversible form of it', async () => {
  const secure = mem();
  const plain = mem();
  await createSessionStore({ secure: secure.kv, plain: plain.kv }).save(userA);
  for (const v of plain.data.values()) {
    assert.ok(!v.includes(userA.token));
    assert.ok(!v.includes(Buffer.from(userA.token).toString('base64')));
  }
});
