import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSessionCore, type SessionView } from './sessionCore.ts';
import { createSessionStore, KEYS } from './sessionStore.ts';
import { auth, fakeApi, flush, mem } from './sessionTestKit.ts';

const noDelay = async () => {};
function setup(opts: { secure?: ReturnType<typeof mem> | null; plain?: ReturnType<typeof mem>; meFails?: boolean } = {}) {
  const secure = opts.secure === undefined ? mem() : opts.secure;
  const plain = opts.plain ?? mem();
  const api = fakeApi({ meFails: opts.meFails });
  let resets = 0;
  const store = createSessionStore({ secure, plain, delay: noDelay });
  const core = createSessionCore({ store, api, onReset: () => resets++, onView: () => {} });
  return { secure, plain, api, core, store, resets: () => resets };
}
const restart = (s: ReturnType<typeof setup>, meFails = false) => setup({ secure: s.secure, plain: s.plain, meFails });

test('sign-in persists once and shows the session', async () => {
  const s = setup();
  await s.core.signIn(auth('a', ['f1']));
  assert.equal(s.core.view().user?.id, 'a');
  assert.equal(s.core.view().farmId, 'f1', 'a single farm is chosen');
  assert.equal(s.secure!.calls.set, 1, 'one write for the record');
  assert.equal(s.core.view().saveIssue, null);
  assert.equal(s.api.token, 't-a');
});

test('restart restores the same user and farm; /auth/me refreshes the rest', async () => {
  const s = setup();
  await s.core.signIn(auth('a', ['f1', 'f2']));
  s.core.selectFarm('f2');
  await flush();
  const r = restart(s);
  await r.core.restore();
  assert.equal(r.core.view().user?.id, 'a');
  assert.equal(r.core.view().farmId, 'f2');
  assert.equal(r.core.view().restoring, false);
});

test('offline restart keeps the stored session (farm shown only when the cached memberships confirm it)', async () => {
  const s = setup();
  await s.core.signIn(auth('a', ['f1', 'f2']));
  s.core.selectFarm('f2');
  await flush();
  const r = restart(s, true);
  await r.core.restore();
  assert.equal(r.core.view().user?.id, 'a');
  assert.equal(r.core.view().farmId, 'f2');
  assert.equal(r.api.farm, 'f2');
});

test('same-user farm change does not sign out; change-farm clears the farm and is stored', async () => {
  const s = setup();
  await s.core.signIn(auth('a', ['f1', 'f2']));
  s.core.selectFarm('f1');
  s.core.changeFarm();
  await flush();
  assert.equal(s.core.view().user?.id, 'a');
  const r = restart(s);
  await r.core.restore();
  assert.equal(r.core.view().user?.id, 'a');
  assert.equal(r.core.view().farmId, null);
});

test('sign-out is durable: a restart shows the login; the caches are gone', async () => {
  const s = setup();
  await s.core.signIn(auth('a'));
  await s.core.signOut();
  assert.equal(s.core.view().user, null);
  assert.equal(s.core.view().signOutIssue, false);
  assert.ok(!s.plain.data.has(KEYS.cache));
  const r = restart(s);
  await r.core.restore();
  assert.equal(r.core.view().user, null);
});

test('sign-out that cannot be stored is reported and can be retried', async () => {
  const secure = mem();
  const s = setup({ secure });
  await s.core.signIn(auth('a'));
  secure.faults.push({ op: 'set', from: 0, count: Infinity }, { op: 'remove', from: 0, count: Infinity });
  await s.core.signOut();
  assert.equal(s.core.view().user, null);
  assert.equal(s.core.view().signOutIssue, true);
  secure.faults.length = 0;
  await s.core.retrySignOut();
  assert.equal(s.core.view().signOutIssue, false);
  const r = restart(s);
  await r.core.restore();
  assert.equal(r.core.view().user, null);
});

test('sign-in whose save fails: works in memory, tells the user, and a restart does not bring the old account back', async () => {
  const secure = mem();
  const s = setup({ secure });
  await s.core.signIn(auth('a'));
  secure.faults.push({ op: 'set', from: secure.calls.set, count: 1 }); // B's record write fails once (the wipe then works)
  await s.core.signIn(auth('b'));
  assert.equal(s.core.view().user?.id, 'b');
  assert.equal(s.core.view().saveIssue, 'restartLogin');
  const r = restart(s);
  await r.core.restore();
  assert.equal(r.core.view().user, null, 'login screen, not account A');
});

test('sign-in whose save AND wipe fail: the user is told an older account may return', async () => {
  const secure = mem();
  const s = setup({ secure });
  await s.core.signIn(auth('a'));
  secure.faults.push({ op: 'set', from: secure.calls.set, count: Infinity }, { op: 'remove', from: 0, count: Infinity });
  await s.core.signIn(auth('b'));
  assert.equal(s.core.view().saveIssue, 'oldMayReturn');
  assert.equal(s.core.view().user?.id, 'b');
});

test('unreadable record: nothing deleted, restore issue shown, retry works', async () => {
  const secure = mem();
  const s = setup({ secure });
  await s.core.signIn(auth('a'));
  secure.faults.push({ op: 'get', from: secure.calls.get, count: Infinity });
  const r = restart(s);
  await r.core.restore();
  assert.equal(r.core.view().restoreIssue, true);
  assert.equal(r.core.view().user, null);
  assert.ok(secure.data.has(KEYS.record));
  secure.faults.length = 0;
  await r.core.restore();
  assert.equal(r.core.view().restoreIssue, false);
  assert.equal(r.core.view().user?.id, 'a');
});

test('a restore that finishes after a sign-in does not replace the signed-in user', async () => {
  const s = setup();
  await s.core.signIn(auth('a'));
  const r = restart(s);
  const p = r.core.restore();
  await r.core.signIn(auth('b'));
  await p;
  assert.equal(r.core.view().user?.id, 'b');
  assert.equal(r.api.token, 't-b');
});

test('a late /auth/me of the earlier user is ignored after a sign-in', async () => {
  const s = setup();
  await s.core.signIn(auth('a'));
  const r = restart(s);
  let release: () => void = () => {};
  const gate = new Promise<void>((res) => (release = res));
  const realMe = r.api.me;
  r.api.me = async () => {
    const x = await realMe();
    await gate;
    return x;
  };
  const p = r.core.restore();
  await flush();
  await r.core.signIn(auth('b'));
  release();
  await p;
  assert.equal(r.core.view().user?.id, 'b');
});

test('/auth/me for another user than the record signs out', async () => {
  const s = setup();
  await s.core.signIn(auth('a'));
  const r = restart(s);
  r.api.me = async () => ({ user: auth('zzz').user, memberships: auth('zzz').memberships });
  await r.core.restore();
  assert.equal(r.core.view().user, null);
  const again = restart(s);
  await again.core.restore();
  assert.equal(again.core.view().user, null);
});

test('onReset runs on every sign-in and sign-out', async () => {
  const s = setup();
  await s.core.signIn(auth('a'));
  await s.core.signOut();
  assert.equal(s.resets(), 2);
});

test('view type has no leftover unverified state', () => {
  const v: SessionView = setup().core.view();
  assert.equal('verified' in v, false);
});
