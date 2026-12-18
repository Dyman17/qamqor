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

test('cancelChangeFarm returns to the farm that was left; nothing to return to at the first login or after a pick', async () => {
  const s = setup();
  await s.core.signIn(auth('a', ['f1', 'f2']));
  s.core.cancelChangeFarm(); // no farm chosen yet: nothing to go back to
  assert.equal(s.core.view().farmId, null);
  s.core.selectFarm('f1');
  s.core.changeFarm();
  assert.equal(s.core.view().farmId, null);
  assert.equal(s.core.view().previousFarmId, 'f1');
  s.core.cancelChangeFarm();
  assert.equal(s.core.view().farmId, 'f1');
  assert.equal(s.api.farm, 'f1');
  assert.equal(s.core.view().previousFarmId, null);
  s.core.changeFarm();
  s.core.selectFarm('f2');
  assert.equal(s.core.view().previousFarmId, null);
  s.core.cancelChangeFarm();
  assert.equal(s.core.view().farmId, 'f2');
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

// --- two tabs / processes sharing one storage ---
test('a slow /auth/me of tab 2 must not write user A back after tab 1 signed out and signed in as B', async () => {
  const tab1 = setup();
  await tab1.core.signIn(auth('a'));
  const tab2 = restart(tab1); // same storage, its own queue
  let release: () => void = () => {};
  const gate = new Promise<void>((res) => (release = res));
  const realMe = tab2.api.me;
  tab2.api.me = async () => {
    const x = await realMe();
    await gate;
    return x;
  };
  const restored = tab2.core.restore();
  await flush();
  await tab1.core.signOut();
  await tab1.core.signIn(auth('b'));
  release();
  await restored;
  await flush();
  const rec = JSON.parse(tab1.secure!.data.get(KEYS.record)!);
  assert.equal(rec.u, 'b', 'the record still names B');
  assert.equal(rec.t, 't-b');
  // tab 2 dropped its stale session and now follows the record
  assert.notEqual(tab2.core.view().user?.id, 'a');
});

test('a background write for a signed-out record is dropped; the local session ends', async () => {
  const tab1 = setup();
  await tab1.core.signIn(auth('a', ['f1', 'f2']));
  const tab2 = restart(tab1);
  await tab2.core.restore();
  await tab1.core.signOut();
  tab2.core.selectFarm('f2'); // background write of A
  await flush();
  assert.equal(tab2.secure!.data.has(KEYS.record), false, 'nothing was written back');
  assert.equal(tab2.core.view().user, null, 'the stale local session ended');
});

test('a memory-only session (save failed) is not dropped by a refused background write', async () => {
  const secure = mem([{ op: 'set', from: 0, count: Infinity }]);
  const s = setup({ secure });
  await s.core.signIn(auth('a', ['f1', 'f2']));
  assert.equal(s.core.view().saveIssue, 'restartLogin');
  s.core.selectFarm('f2');
  await flush();
  assert.equal(s.core.view().user?.id, 'a');
  assert.equal(s.core.view().farmId, 'f2');
});

test('sync(): the record changed to another user (storage event): the local session follows it', async () => {
  const tab1 = setup();
  await tab1.core.signIn(auth('a'));
  const tab2 = restart(tab1);
  await tab2.core.restore();
  await tab1.core.signOut();
  await tab1.core.signIn(auth('b'));
  await tab2.core.sync();
  assert.equal(tab2.core.view().user?.id, 'b');
  await tab1.core.signOut();
  await tab2.core.sync();
  assert.equal(tab2.core.view().user, null);
});

test('sign-out shows a pending state until the store reports durable or failed', async () => {
  const secure = mem();
  const s = setup({ secure });
  await s.core.signIn(auth('a'));
  let release: () => void = () => {};
  const gate = new Promise<void>((res) => (release = res));
  const realSet = secure!.set.bind(secure);
  secure!.set = async (k, v) => {
    await gate;
    return realSet(k, v);
  };
  const p = s.core.signOut();
  await flush();
  assert.equal(s.core.view().user, null, 'the session is gone at once');
  assert.equal(s.core.view().signingOut, true, 'but the login screen waits for the store');
  release();
  await p;
  assert.equal(s.core.view().signingOut, false);
  assert.equal(s.core.view().signOutIssue, false);
});

test('sign-out that fails ends the pending state with an issue', async () => {
  const secure = mem();
  const s = setup({ secure });
  await s.core.signIn(auth('a'));
  secure!.faults.push({ op: 'set', from: 0, count: Infinity }, { op: 'remove', from: 0, count: Infinity });
  await s.core.signOut();
  assert.equal(s.core.view().signingOut, false);
  assert.equal(s.core.view().signOutIssue, true);
});

test('a login answer from before a logout is refused (auth epoch)', async () => {
  const s = setup();
  const epochAtSubmit = s.core.view().epoch;
  await s.core.signOut(); // logout while the form was mounted
  await s.core.signIn(auth('a'), { epoch: epochAtSubmit });
  assert.equal(s.core.view().user, null);
  await s.core.signIn(auth('a'), { epoch: s.core.view().epoch });
  assert.equal(s.core.view().user?.id, 'a');
});

test('sign-out wipes the offline snapshot; a wipe that is not durable is reported like a sign-out that did not persist', async () => {
  for (const durable of [true, false]) {
    let wipes = 0;
    const secure = mem();
    const store = createSessionStore({ secure, plain: mem(), delay: noDelay });
    const core = createSessionCore({ store, api: fakeApi(), onReset: () => {}, onView: () => {}, wipeSnapshots: async () => { wipes++; return { durable }; } });
    await core.signIn(auth('a'));
    await core.signOut();
    assert.equal(wipes, 1);
    assert.equal(core.view().signOutIssue, !durable);
    if (!durable) {
      await core.retrySignOut();
      assert.equal(wipes, 2, 'the retry wipes again');
    }
  }
});

test('a wipe that throws is a failed sign-out clean-up, not a crash', async () => {
  const store = createSessionStore({ secure: mem(), plain: mem(), delay: noDelay });
  const core = createSessionCore({ store, api: fakeApi(), onReset: () => {}, onView: () => {}, wipeSnapshots: () => Promise.reject(new Error('disk')) });
  await core.signIn(auth('a'));
  await core.signOut();
  assert.equal(core.view().signOutIssue, true);
  assert.equal(core.view().signingOut, false);
});

test('the session ended in another tab: the snapshot is wiped here too', async () => {
  let wipes = 0;
  const secure = mem();
  const store = createSessionStore({ secure, plain: mem(), delay: noDelay });
  const core = createSessionCore({ store, api: fakeApi(), onReset: () => {}, onView: () => {}, wipeSnapshots: async () => { wipes++; return { durable: true }; } });
  await core.signIn(auth('a'));
  secure.data.clear(); // the record is gone (signed out elsewhere)
  await core.sync();
  assert.equal(core.view().user, null);
  assert.equal(wipes, 1);
});

test('replaceToken: the same user keeps the farm, gets the new token, the record follows; another user is refused', async () => {
  const s = setup();
  await s.core.signIn(auth('a', ['f1', 'f2']));
  s.core.selectFarm('f2');
  await flush();
  const before = s.resets();
  const next = { ...auth('a', ['f1', 'f2']), token: 't-a-new' };
  assert.equal(await s.core.replaceToken(next), true);
  assert.equal(s.api.token, 't-a-new');
  assert.equal(s.core.view().farmId, 'f2', 'the farm stays');
  assert.equal(s.resets(), before, 'nothing is reset: the data on the screens stays');
  const stored = await s.store.load();
  assert.equal(stored.status === 'session' ? stored.session.token : null, 't-a-new', 'the record holds the NEW token (a restart restores it)');
  assert.equal(await s.core.replaceToken(auth('b')), false, 'a token of another user is not adopted');
  assert.equal(s.api.token, 't-a-new');
});
