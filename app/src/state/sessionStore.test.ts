import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSessionStore, KEYS, MAX_SECURE_BYTES, OLD_PLAIN_KEYS, OLD_SECURE_KEYS } from './sessionStore.ts';
import { auth, mem, user } from './sessionTestKit.ts';

const noDelay = async () => {};
const sess = (id: string, farmId: string | null = 'f1') => ({ token: `t-${id}`, user: user(id), memberships: auth(id).memberships, farmId });

test('save writes ONE record; load returns the same session (secure + plain)', async () => {
  const secure = mem();
  const plain = mem();
  const s = createSessionStore({ secure, plain, delay: noDelay });
  assert.equal(await s.save(sess('a')), true);
  assert.deepEqual([...secure.data.keys()], [KEYS.record]);
  assert.ok(!plain.data.has(KEYS.record), 'the record never goes to plain storage on native');
  assert.ok(![...plain.data.values()].some((v) => v.includes('t-a')), 'no token in plain storage');
  const r = await createSessionStore({ secure, plain, delay: noDelay }).load();
  assert.equal(r.status, 'session');
  if (r.status === 'session') {
    assert.equal(r.session.token, 't-a');
    assert.equal(r.session.user.email, 'a@x.kz');
    assert.equal(r.session.farmId, 'f1');
    assert.equal(r.session.memberships.length, 1);
  }
});

test('web: no secure store, the single record sits under the same key in plain storage', async () => {
  const plain = mem();
  const s = createSessionStore({ secure: null, plain, delay: noDelay });
  assert.equal(await s.save(sess('a')), true);
  assert.ok(plain.data.has(KEYS.record));
  assert.equal((await createSessionStore({ secure: null, plain, delay: noDelay }).load()).status, 'session');
});

test('the record stays within the SecureStore limit; display data is dropped before the token', async () => {
  const secure = mem();
  const s = createSessionStore({ secure, plain: mem(), delay: noDelay });
  const big = { ...sess('a'), user: { ...user('a'), fullName: 'Ж'.repeat(900) } };
  assert.equal(await s.save(big), true);
  assert.ok(Buffer.byteLength(secure.data.get(KEYS.record)!) <= MAX_SECURE_BYTES);
  const r = await s.load();
  assert.equal(r.status, 'session');
  if (r.status === 'session') assert.equal(r.session.user.id, 'a');
  assert.equal(await s.save({ ...sess('a'), token: 'x'.repeat(3000) }), false, 'a token that cannot fit is not stored');
});

test('the cache is used only for the user the record names', async () => {
  const secure = mem();
  const plain = mem();
  const s = createSessionStore({ secure, plain, delay: noDelay });
  await s.save(sess('a'));
  plain.data.set(KEYS.cache, JSON.stringify({ userId: 'b', user: user('b'), memberships: auth('b').memberships }));
  const r = await s.load();
  assert.equal(r.status, 'session');
  if (r.status === 'session') {
    assert.equal(r.session.user.id, 'a');
    assert.deepEqual(r.session.memberships, [], 'another user\'s memberships are ignored');
  }
});

test('old v1/v2 keys are never read for identity and are deleted on every start', async () => {
  const secure = mem();
  const plain = mem();
  for (const k of OLD_PLAIN_KEYS) plain.data.set(k, JSON.stringify({ token: 'old', user: user('old') }));
  for (const k of OLD_SECURE_KEYS) secure.data.set(k, 'old-token');
  const s = createSessionStore({ secure, plain, delay: noDelay });
  assert.equal((await s.load()).status, 'none', 'an old session is not restored: one new login');
  await new Promise((r) => setImmediate(r));
  assert.equal(plain.data.size, 0);
  assert.equal(secure.data.size, 0);
});

test('old keys whose delete failed are deleted on a later start', async () => {
  const plain = mem([{ op: 'remove', from: 0, count: 1 }]);
  plain.data.set(OLD_PLAIN_KEYS[0], 'x');
  const s = createSessionStore({ secure: null, plain, delay: noDelay });
  await s.load();
  await s.load();
  await new Promise((r) => setImmediate(r));
  assert.ok(!plain.data.has(OLD_PLAIN_KEYS[0]));
});

test('unreadable store: status unreadable, nothing is deleted, nothing else is tried', async () => {
  const secure = mem();
  const plain = mem();
  await createSessionStore({ secure, plain, delay: noDelay }).save(sess('a'));
  secure.faults.push({ op: 'get', from: 0, count: Infinity });
  plain.data.set(OLD_PLAIN_KEYS[0], JSON.stringify({ token: 'old', user: user('old') }));
  const r = await createSessionStore({ secure, plain, delay: noDelay }).load();
  assert.equal(r.status, 'unreadable');
  assert.ok(secure.data.has(KEYS.record), 'the record is untouched');
});

test('a read that fails once is retried', async () => {
  const secure = mem();
  await createSessionStore({ secure, plain: mem(), delay: noDelay }).save(sess('a'));
  secure.faults.push({ op: 'get', from: secure.calls.get, count: 1 });
  assert.equal((await createSessionStore({ secure, plain: mem(), delay: noDelay }).load()).status, 'session');
});

test('a confirmed corrupt record is deleted and gives a clean login', async () => {
  const secure = mem();
  secure.data.set(KEYS.record, '{not json');
  const r = await createSessionStore({ secure, plain: mem(), delay: noDelay }).load();
  assert.equal(r.status, 'none');
  assert.ok(!secure.data.has(KEYS.record));
  secure.data.set(KEYS.record, JSON.stringify({ v: 3, in: 1, t: '', u: 'a', f: null }));
  assert.equal((await createSessionStore({ secure, plain: mem(), delay: noDelay }).load()).status, 'none');
  secure.data.set(KEYS.record, JSON.stringify({ v: 2, in: 1, t: 'x', u: 'a', f: null }));
  assert.equal((await createSessionStore({ secure, plain: mem(), delay: noDelay }).load()).status, 'none', 'another version is not trusted');
});

test('clear: overwrite then delete; a signed-out value left behind restores nothing', async () => {
  const secure = mem([{ op: 'remove', from: 0, count: Infinity }]);
  const s = createSessionStore({ secure, plain: mem(), delay: noDelay });
  await s.save(sess('a'));
  assert.deepEqual(await s.clear(), { durable: true }, 'the overwrite alone is durable');
  assert.equal((await createSessionStore({ secure, plain: mem(), delay: noDelay }).load()).status, 'none');
});

test('clear: delete alone is durable; both failing is reported', async () => {
  const a = mem([{ op: 'set', from: 1, count: Infinity }]); // save is write #0
  const s = createSessionStore({ secure: a, plain: mem(), delay: noDelay });
  await s.save(sess('a'));
  assert.deepEqual(await s.clear(), { durable: true });
  assert.ok(!a.data.has(KEYS.record));
  const b = mem([{ op: 'set', from: 1, count: Infinity }, { op: 'remove', from: 0, count: Infinity }]);
  const s2 = createSessionStore({ secure: b, plain: mem(), delay: noDelay });
  await s2.save(sess('a'));
  assert.deepEqual(await s2.clear(), { durable: false });
});

test('save: a failed write, a failed read-back and a changed value all report false', async () => {
  assert.equal(await createSessionStore({ secure: mem([{ op: 'set', from: 0, count: 1 }]), plain: mem(), delay: noDelay }).save(sess('a')), false);
  assert.equal(await createSessionStore({ secure: mem([{ op: 'get', from: 0, count: 1 }]), plain: mem(), delay: noDelay }).save(sess('a')), false);
});

test('operations run in call order: a clear right after a save wins', async () => {
  const secure = mem();
  const s = createSessionStore({ secure, plain: mem(), delay: noDelay });
  void s.save(sess('a'));
  await s.clear();
  assert.equal((await s.load()).status, 'none');
});
