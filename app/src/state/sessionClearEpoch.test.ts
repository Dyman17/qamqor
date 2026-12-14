// A slow, failing wipe at sign-out must not overwrite the state of a sign-in that started while it was running.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSessionCore } from './sessionCore.ts';
import { createSessionStore } from './sessionStore.ts';
import { auth, fakeApi, flush, mem } from './sessionTestKit.ts';

test('a late "not durable" answer of the sign-out wipe does not touch the state of a newer sign-in', async () => {
  const plain = mem();
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const realRemove = plain.remove.bind(plain);
  const realSet = plain.set.bind(plain);
  let armed = false; // the wipe of the sign-out is slow, then every try fails (3 tries for the overwrite, 3 for the delete)
  let failures = 0;
  const wipeCall = async (real: () => Promise<void>) => {
    if (!armed) return real();
    await gate;
    if (failures < 6) {
      failures++;
      throw new Error('wipe failed');
    }
    return real();
  };
  plain.set = (k, v) => wipeCall(() => realSet(k, v));
  plain.remove = (k) => wipeCall(() => realRemove(k));
  const store = createSessionStore({ secure: null, plain, delay: async () => {} });
  const core = createSessionCore({ store, api: fakeApi(), onReset: () => {}, onView: () => {} });
  await core.signIn(auth('a'));
  await flush();
  armed = true;
  const out = core.signOut();
  await flush();
  assert.equal(core.view().signingOut, true);
  const inB = core.signIn(auth('b')); // its write is queued behind the wipe: do not wait for it yet
  await flush();
  const before = core.view();
  assert.equal(before.user?.id, 'b');
  assert.equal(before.signOutIssue, false);
  release();
  await out;
  armed = false;
  await inB;
  await flush();
  const after = core.view();
  assert.equal(after.user?.id, 'b');
  assert.equal(after.signOutIssue, false, 'the old wipe told the new account that its sign-out did not persist');
  assert.equal(after.signingOut, false);
});
