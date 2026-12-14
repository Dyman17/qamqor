import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAttemptRunner, type Timers } from './attemptRunner.ts';

function clock() {
  let now = 0;
  const q: { id: number; at: number; fn: () => void }[] = [];
  let n = 0;
  const timers: Timers = {
    set: (fn, ms) => {
      const id = ++n;
      q.push({ id, at: now + ms, fn });
      return id;
    },
    clear: (h) => {
      const i = q.findIndex((x) => x.id === h);
      if (i >= 0) q.splice(i, 1);
    },
  };
  return {
    timers,
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        q.sort((a, b) => a.at - b.at);
        const next = q[0];
        if (!next || next.at > end) break;
        q.shift();
        now = next.at;
        next.fn();
      }
      now = end;
    },
  };
}
const defer = <T>() => {
  let ok!: (v: T) => void;
  let no!: (e: unknown) => void;
  const p = new Promise<T>((a, b) => ((ok = a), (no = b)));
  return { p, ok, no };
};
const tick = () => new Promise((r) => setImmediate(r));
function spy() {
  const log: string[] = [];
  return { log, h: { onWaking: () => log.push('waking'), onSuccess: (v: unknown) => log.push('ok:' + v), onError: (_e: unknown, t: boolean) => log.push('err:' + t) } };
}

test('success is delivered once', async () => {
  const c = clock();
  const r = createAttemptRunner({ timers: c.timers });
  const d = defer<string>();
  const s = spy();
  r.run(() => d.p, s.h);
  assert.equal(r.pending(), true);
  d.ok('x');
  await tick();
  assert.deepEqual(s.log, ['ok:x']);
  assert.equal(r.pending(), false);
});

test('a response that arrives after cancel() signs nobody in', async () => {
  const c = clock();
  const r = createAttemptRunner({ timers: c.timers });
  const d = defer<string>();
  const s = spy();
  r.run(() => d.p, s.h);
  r.cancel();
  d.ok('late');
  await tick();
  assert.deepEqual(s.log, []);
});

test('a late failure after cancel() shows nothing', async () => {
  const r = createAttemptRunner({ timers: clock().timers });
  const d = defer<string>();
  const s = spy();
  r.run(() => d.p, s.h);
  r.cancel();
  d.no(new Error('x'));
  await tick();
  assert.deepEqual(s.log, []);
});

test('a newer run replaces the older one: only the newer answer is delivered', async () => {
  const r = createAttemptRunner({ timers: clock().timers });
  const a = defer<string>();
  const b = defer<string>();
  const s = spy();
  r.run(() => a.p, s.h);
  r.run(() => b.p, s.h);
  a.ok('A');
  b.ok('B');
  await tick();
  assert.deepEqual(s.log, ['ok:B']);
});

test('cancel aborts the request signal', () => {
  const r = createAttemptRunner({ timers: clock().timers });
  let sig: AbortSignal | null = null;
  r.run((s) => ((sig = s), new Promise(() => {})), spy().h);
  assert.equal(sig!.aborted, false);
  r.cancel();
  assert.equal(sig!.aborted, true);
});

test('waking notice after the waking delay, timeout after the timeout; the abort error is reported as timed out', async () => {
  const c = clock();
  const r = createAttemptRunner({ timers: c.timers, wakingMs: 6000, timeoutMs: 60000 });
  const s = spy();
  r.run(
    (sig) => new Promise((_, no) => sig.addEventListener('abort', () => no(new Error('aborted')))),
    s.h,
  );
  c.advance(5999);
  assert.deepEqual(s.log, []);
  c.advance(1);
  assert.deepEqual(s.log, ['waking']);
  c.advance(54000);
  await tick();
  assert.deepEqual(s.log, ['waking', 'err:true']);
  assert.equal(r.pending(), false);
});

test('no waking notice after an answer or a cancel', async () => {
  const c = clock();
  const r = createAttemptRunner({ timers: c.timers });
  const d = defer<string>();
  const s = spy();
  r.run(() => d.p, s.h);
  d.ok('x');
  await tick();
  c.advance(100000);
  assert.deepEqual(s.log, ['ok:x']);
  const s2 = spy();
  r.run(() => new Promise(() => {}), s2.h);
  r.cancel();
  c.advance(100000);
  assert.deepEqual(s2.log, []);
});

test('a synchronous throw is an error, not a crash', async () => {
  const r = createAttemptRunner({ timers: clock().timers });
  const s = spy();
  r.run(() => {
    throw new Error('x');
  }, s.h);
  await tick();
  assert.deepEqual(s.log, ['err:false']);
});

test('timeout is terminal: reported once, a later success is ignored', async () => {
  const c = clock();
  const r = createAttemptRunner({ timers: c.timers, wakingMs: 6000, timeoutMs: 60000 });
  const d = defer<string>();
  const s = spy();
  r.run(() => d.p, s.h); // a fetch that ignores the abort signal and answers late
  c.advance(60000);
  assert.deepEqual(s.log, ['waking', 'err:true'], 'the timeout is reported at once, without waiting for the request');
  assert.equal(r.pending(), false);
  d.ok('late success');
  await tick();
  assert.deepEqual(s.log, ['waking', 'err:true'], 'the late success signs nobody in and nothing else is reported');
});

test('timeout then the abort error of the request does not report a second time', async () => {
  const c = clock();
  const r = createAttemptRunner({ timers: c.timers });
  const s = spy();
  r.run((sig) => new Promise((_, no) => sig.addEventListener('abort', () => no(new Error('aborted')))), s.h);
  c.advance(60000);
  await tick();
  assert.equal(s.log.filter((x) => x.startsWith('err')).length, 1);
});
