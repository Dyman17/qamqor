import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionStore, KEYS, type KV, type StoredSession } from './sessionStore.ts';
import { createSessionCore, type CoreApi, type SessionView } from './sessionCore.ts';
import type { AuthResponse } from '../types';

function mem(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const log: { op: string; key: string }[] = [];
  const failRemove = new Set<string>();
  const failSet = new Set<string>();
  const failGet = new Map<string, number>();
  const history: Map<string, string>[] = []; // the content after every write
  const kv: KV = {
    async get(k) {
      const n = failGet.get(k) ?? 0;
      if (n > 0) { failGet.set(k, n - 1); throw new Error('read error'); }
      return data.get(k) ?? null;
    },
    async set(k, v) { if (failSet.has(k)) throw new Error('w'); log.push({ op: 'set', key: k }); data.set(k, v); history.push(new Map(data)); },
    async remove(k) { if (failRemove.has(k)) throw new Error('r'); log.push({ op: 'remove', key: k }); data.delete(k); history.push(new Map(data)); },
  };
  return { kv, data, log, failRemove, failSet, failGet, history };
}
const delay = async () => {};

const userA = { id: 'u1', email: 'a@b.kz', fullName: 'A', phone: null };
const userB = { id: 'u2', email: 'b@b.kz', fullName: 'B', phone: null };
const A: AuthResponse = { token: 'tok-a', user: userA, memberships: [{ farmId: 'fa', farmName: 'FA', role: 'OWNER' }] };
const B: AuthResponse = { token: 'tok-b', user: userB, memberships: [{ farmId: 'fb1', farmName: 'B1', role: 'OWNER' }, { farmId: 'fb2', farmName: 'B2', role: 'WORKER' }] };

function setup(opts: { secure?: ReturnType<typeof mem>; plain?: ReturnType<typeof mem>; me?: () => Promise<{ user: typeof userA; memberships: AuthResponse['memberships'] }> } = {}) {
  const secure = opts.secure ?? mem();
  const plain = opts.plain ?? mem();
  const store = createSessionStore({ secure: secure.kv, plain: plain.kv, delay });
  let gen = 0;
  let curToken: string | null = null;
  const calls: string[] = [];
  const api: CoreApi = {
    setAuthToken: (t) => { gen++; curToken = t; calls.push('token:' + t); },
    setFarmId: (f) => { calls.push('farm:' + f); },
    // the server answers for the user of the token it receives
    me: opts.me ?? (async () => (curToken === B.token ? { user: userB, memberships: B.memberships } : { user: userA, memberships: A.memberships })),
    authGeneration: () => gen,
  };
  let resets = 0;
  let last: SessionView | null = null;
  const core = createSessionCore({ store, api, onReset: () => resets++, onView: (v) => (last = v) });
  const flush = () => store.load(); // runs after every queued store operation
  return { core, store, secure, plain, calls, flush, resets: () => resets, last: () => last! };
}

test('H3: sign-in of B over A persists exactly once and never combines B\'s token with A\'s snapshot', async () => {
  const secure = mem();
  const plain = mem();
  const s = setup({ secure, plain });
  s.core.signIn(A);
  await s.flush();
  secure.log.length = 0; plain.log.length = 0; secure.history.length = 0; plain.history.length = 0;

  s.core.signIn(B);
  await s.flush();
  assert.equal(plain.log.filter((l) => l.key === KEYS.snapshot && l.op === 'set').length, 1, 'one snapshot write');
  assert.equal(secure.log.filter((l) => l.key === KEYS.token && l.op === 'set').length, 1, 'one token write');
  const final = await createSessionStore({ secure: secure.kv, plain: plain.kv, delay }).load();
  assert.deepEqual(final, { token: B.token, user: userB, memberships: B.memberships, farmId: null });
  // the snapshot ever written during B's sign-in holds B's user
  for (const h of plain.history) {
    const raw = h.get(KEYS.snapshot);
    if (raw) assert.equal(JSON.parse(raw).user.id, 'u2');
  }
});

test('H3: B has several farms: no farm is chosen, the farm picker follows', () => {
  const s = setup();
  s.core.signIn(A);
  s.core.signIn(B);
  assert.equal(s.core.view().farmId, null);
  assert.equal(s.core.view().user!.id, 'u2');
  assert.deepEqual(s.calls.filter((c) => c.startsWith('farm:')).slice(-1), ['farm:null']);
  assert.equal(s.resets(), 2);
});

test('H3: a farm change after sign-in keeps the same login stored', async () => {
  const s = setup();
  s.core.signIn(B);
  s.core.selectFarm('fb2');
  await s.flush();
  const again = await createSessionStore({ secure: s.secure.kv, plain: s.plain.kv, delay }).load();
  assert.equal(again!.farmId, 'fb2');
  assert.equal(again!.token, B.token);
});

// ---- H4 -------------------------------------------------------------------------------------------

test('H4: sign-out with every deletion failing is still durable (marker); a restart stays signed out', async () => {
  const s = setup();
  s.core.signIn(A);
  await s.flush();
  for (const k of [KEYS.token, KEYS.bind]) s.secure.failRemove.add(k);
  for (const k of [KEYS.snapshot, KEYS.legacy]) s.plain.failRemove.add(k);
  await s.core.signOut();
  assert.equal(s.core.view().signOutIssue, false);
  const restart = setup({ secure: s.secure, plain: s.plain });
  await restart.core.restore();
  assert.equal(restart.core.view().user, null);
  assert.equal(restart.core.view().restoring, false);
});

test('H4: nothing durable: the user is told, a retry clears the notice once storage works', async () => {
  const s = setup();
  s.core.signIn(A);
  await s.flush();
  s.secure.failSet.add(KEYS.signedOut); s.plain.failSet.add(KEYS.signedOut);
  s.secure.failRemove.add(KEYS.token);
  await s.core.signOut();
  assert.equal(s.core.view().signOutIssue, true);
  assert.equal(s.core.view().user, null); // signed out in this run anyway
  s.secure.failSet.clear(); s.secure.failRemove.clear();
  await s.core.retrySignOut();
  assert.equal(s.core.view().signOutIssue, false);
  const restart = setup({ secure: s.secure, plain: s.plain });
  await restart.core.restore();
  assert.equal(restart.core.view().user, null);
});

test('H4: signing in again after a sign-out works and clears the notice', async () => {
  const s = setup();
  s.core.signIn(A);
  await s.core.signOut();
  s.core.signIn(B);
  await s.flush();
  assert.equal(s.core.view().signOutIssue, false);
  const restart = setup({ secure: s.secure, plain: s.plain });
  await restart.core.restore();
  assert.equal(restart.core.view().user!.id, 'u2');
});

// ---- M5 -------------------------------------------------------------------------------------------

test('M5: an unreadable store leaves the session untouched and offers a retry instead of a silent logout', async () => {
  const s = setup();
  s.core.signIn(A);
  await s.flush();
  const before = JSON.stringify([...s.secure.data, ...s.plain.data]);
  s.secure.failGet.set(KEYS.token, Infinity);
  const r = setup({ secure: s.secure, plain: s.plain });
  await r.core.restore();
  assert.equal(r.core.view().user, null);
  assert.equal(r.core.view().restoreIssue, true);
  assert.equal(r.core.view().restoring, false);
  s.secure.failGet.clear();
  assert.equal(JSON.stringify([...s.secure.data, ...s.plain.data]), before);
  await r.core.restore();
  assert.equal(r.core.view().restoreIssue, false);
  assert.equal(r.core.view().user!.id, 'u1');
});

// ---- unbound v2 records ---------------------------------------------------------------------------

const unbound = () => ({
  secure: mem({ [KEYS.token]: 'tok-a' }),
  plain: mem({ [KEYS.snapshot]: JSON.stringify({ user: userA, memberships: A.memberships, farmId: 'fa' }) }),
});

test('unbound record + /auth/me for the same user: confirmed and bound', async () => {
  const { secure, plain } = unbound();
  const s = setup({ secure, plain });
  await s.core.restore();
  assert.equal(s.core.view().verified, true);
  assert.equal(s.core.view().user!.id, 'u1');
  assert.ok(secure.data.has(KEYS.bind));
  const again = await createSessionStore({ secure: secure.kv, plain: plain.kv, delay }).loadResult();
  assert.equal(again.status === 'session' && again.unbound, false);
});

test('unbound record while offline: kept, shown as not confirmed, confirmed on a later verify', async () => {
  const { secure, plain } = unbound();
  let offline = true;
  const s = setup({ secure, plain, me: async () => { if (offline) throw new Error('offline'); return { user: userA, memberships: A.memberships }; } });
  await s.core.restore();
  assert.equal(s.core.view().user!.id, 'u1');
  assert.equal(s.core.view().verified, false);
  assert.equal(secure.data.has(KEYS.bind), false);
  offline = false;
  await s.core.verify();
  assert.equal(s.core.view().verified, true);
  assert.ok(secure.data.has(KEYS.bind));
});

test('unbound record whose token belongs to another user (mixed): not trusted, signed out and cleaned', async () => {
  const { secure, plain } = unbound();
  const s = setup({ secure, plain, me: async () => ({ user: userB, memberships: B.memberships }) });
  await s.core.restore();
  assert.equal(s.core.view().user, null);
  const restart = setup({ secure, plain });
  await restart.core.restore();
  assert.equal(restart.core.view().user, null);
});

test('a late /auth/me of a restored session does not touch a user who signed in meanwhile', async () => {
  const { secure, plain } = unbound();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const s = setup({ secure, plain, me: async () => { await gate; return { user: userA, memberships: A.memberships }; } });
  const restoring = s.core.restore();
  await new Promise((r) => setTimeout(r, 10));
  s.core.signIn(B);
  release();
  await restoring;
  await s.flush();
  assert.equal(s.core.view().user!.id, 'u2');
  const after = await createSessionStore({ secure: secure.kv, plain: plain.kv, delay }).load();
  assert.equal(after!.user.id, 'u2');
});
