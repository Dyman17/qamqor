// Fault injection: every read, write and delete fails once (at every position) and permanently, in the secure store, the plain
// store, and with no secure store (web), across login, farm change, logout, account switch and restart.
//
// Invariant: after a restart the user is the last durably signed-in one or the login screen. Never another user, never a user
// who signed out (unless the user was told the sign-out did not persist, or that an older account may return).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSessionCore } from './sessionCore.ts';
import { createSessionStore } from './sessionStore.ts';
import { auth, fakeApi, flush, mem, type Fault, type Op } from './sessionTestKit.ts';

const noDelay = async () => {};
const OPS: Op[] = ['get', 'set', 'remove'];
const plans: { name: string; make: (op: Op) => Fault[] }[] = [
  ...[0, 1, 2, 3, 4, 5, 6, 7].map((k) => ({ name: `once at call ${k}`, make: (op: Op): Fault[] => [{ op, from: k, count: 1 }] })),
  { name: 'permanent', make: (op) => [{ op, from: 0, count: Infinity }] },
  { name: 'write lands, then throws (once)', make: (op) => [{ op, from: 0, count: 1, after: true }] },
  { name: 'write lands, then throws (permanent)', make: (op) => [{ op, from: 0, count: Infinity, after: true }] },
];

type Layout = 'native' | 'web';
interface Env {
  secure: ReturnType<typeof mem> | null;
  plain: ReturnType<typeof mem>;
}
function boot(env: Env, meFails = false) {
  const api = fakeApi({ meFails });
  const store = createSessionStore({ secure: env.secure, plain: env.plain, delay: noDelay });
  const core = createSessionCore({ store, api, onReset: () => {}, onView: () => {} });
  return { api, core };
}
const noFaults = (env: Env) => {
  env.secure && (env.secure.faults.length = 0);
  env.plain.faults.length = 0;
};
const anyIssue = (v: { signOutIssue: boolean; saveIssue: unknown }) => v.signOutIssue || v.saveIssue === 'oldMayReturn';

for (const layout of ['native', 'web'] as Layout[]) {
  for (const target of layout === 'native' ? (['secure', 'plain'] as const) : (['plain'] as const)) {
    for (const op of OPS) {
      for (const plan of plans) {
        const label = `${layout} / ${target} ${op} fails: ${plan.name}`;

        test(`${label}: login A, farm change, switch to B, restart`, async () => {
          const env: Env = { secure: layout === 'native' ? mem() : null, plain: mem() };
          const faulty = target === 'secure' ? env.secure! : env.plain;
          const a = boot(env);
          faulty.faults.push(...plan.make(op));
          await a.core.signIn(auth('a', ['f1', 'f2']));
          a.core.selectFarm('f2');
          await flush();
          await a.core.signOut();
          await a.core.signIn(auth('b', ['f1']));
          await flush();
          const told = anyIssue(a.core.view());
          const last = a.core.view();

          // restart 1: storage healthy
          noFaults(env);
          const r1 = boot(env);
          await r1.core.restore();
          const got = r1.core.view().user?.id ?? null;
          if (told) assert.ok(got === null || got === 'a' || got === 'b', `${label}: ${got}`);
          else assert.ok(got === null || got === 'b', `${label}: restored ${got}, expected b or login`);
          if (last.saveIssue === 'restartLogin' && !told) assert.equal(got, null, `${label}: told to log in again, but a user came back`);

          // restart 2: the same faults hit the read at start
          const env2: Env = { secure: env.secure, plain: env.plain };
          (target === 'secure' ? env2.secure! : env2.plain).faults.push(...plan.make(op));
          const r2 = boot(env2);
          await r2.core.restore();
          const got2 = r2.core.view().user?.id ?? null;
          assert.ok(got2 === null || got2 === 'b' || (told && got2 === 'a'), `${label}: restart under fault restored ${got2}`);
        });

        test(`${label}: login A then logout, restart`, async () => {
          const env: Env = { secure: layout === 'native' ? mem() : null, plain: mem() };
          const faulty = target === 'secure' ? env.secure! : env.plain;
          const a = boot(env);
          await a.core.signIn(auth('a'));
          await flush();
          faulty.faults.push(...plan.make(op));
          await a.core.signOut();
          const told = a.core.view().signOutIssue;
          noFaults(env);
          const r = boot(env);
          await r.core.restore();
          const got = r.core.view().user?.id ?? null;
          if (!told) assert.equal(got, null, `${label}: logged out but ${got} came back and the user was not told`);
          else {
            // told: a retry with healthy storage makes it durable
            await a.core.retrySignOut();
            assert.equal(a.core.view().signOutIssue, false);
            const r2 = boot(env);
            await r2.core.restore();
            assert.equal(r2.core.view().user, null, `${label}: retry did not persist the logout`);
          }
        });

        test(`${label}: restart with a stored user`, async () => {
          const env: Env = { secure: layout === 'native' ? mem() : null, plain: mem() };
          const a = boot(env);
          await a.core.signIn(auth('a', ['f1', 'f2']));
          a.core.selectFarm('f1');
          await flush();
          (target === 'secure' ? (env.secure ?? env.plain) : env.plain).faults.push(...plan.make(op));
          const r = boot(env);
          await r.core.restore();
          await flush();
          const v = r.core.view();
          // never another user; the stored user, or an honest "cannot read" / clean login
          assert.ok(v.user === null || v.user.id === 'a', `${label}: ${v.user?.id}`);
          // an unreadable record is never deleted
          if (v.restoreIssue) {
            noFaults(env);
            const again = boot(env);
            await again.core.restore();
            assert.equal(again.core.view().user?.id, 'a', `${label}: the record was lost after an unreadable start`);
          }
        });
      }
    }
  }
}
