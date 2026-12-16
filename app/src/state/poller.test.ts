import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPoller, pollDelay, type Timers } from './poller.ts';

function fakeTimers() {
  let now = 0;
  let seq = 0;
  const q = new Map<number, { at: number; fn: () => void }>();
  const timers: Timers = {
    set: (fn, ms) => {
      const id = ++seq;
      q.set(id, { at: now + ms, fn });
      return id;
    },
    clear: (h) => void q.delete(h as number),
  };
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      const next = [...q.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > end) break;
      now = next[1].at;
      q.delete(next[0]);
      next[1].fn();
      await Promise.resolve();
      await Promise.resolve();
    }
    now = end;
  };
  return { timers, advance, pending: () => q.size };
}

test('delay: 30 s, doubling after failures, capped at 2 minutes', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 9].map((n) => pollDelay(n)), [30000, 60000, 120000, 120000, 120000, 120000]);
});

test('poller: ticks every 30 s, nothing before the first wait', async () => {
  const t = fakeTimers();
  let n = 0;
  const p = createPoller(async () => (n++, true), t.timers);
  p.start();
  await t.advance(29_999);
  assert.equal(n, 0);
  await t.advance(1);
  assert.equal(n, 1);
  await t.advance(30_000);
  assert.equal(n, 2);
  p.stop();
  await t.advance(300_000);
  assert.equal(n, 2, 'stopped: no more ticks, no timer left');
  assert.equal(t.pending(), 0);
});

test('poller: failures back off 60 s, 120 s, 120 s; a success returns to 30 s', async () => {
  const t = fakeTimers();
  const results = [false, false, false, true, true];
  const times: number[] = [];
  let clock = 0;
  let i = 0;
  const p = createPoller(async () => {
    times.push(clock);
    return results[i++] ?? true;
  }, t.timers);
  p.start();
  for (let s = 0; s < 600; s++) {
    clock += 1000;
    await t.advance(1000);
  }
  // first at 30, then +60 (fail), +120 (fail), +120 (fail), then success -> +30 -> +30
  assert.deepEqual(times.slice(0, 6), [30000, 90000, 210000, 330000, 360000, 390000]);
  p.stop();
});

test('poller: a slow request is never overlapped', async () => {
  const t = fakeTimers();
  let running = 0;
  let max = 0;
  let release: (() => void) | null = null;
  const p = createPoller(() => {
    running++;
    max = Math.max(max, running);
    return new Promise<boolean>((res) => {
      release = () => {
        running--;
        res(true);
      };
    });
  }, t.timers);
  p.start();
  await t.advance(30_000);
  assert.equal(p.busy(), true);
  await t.advance(120_000); // the request is still open: no second one starts
  assert.equal(max, 1);
  release!();
  await Promise.resolve();
  await Promise.resolve();
  await t.advance(30_000);
  assert.equal(max, 1);
  p.stop();
});

test('poller: an answer that arrives after stop() schedules nothing; a throwing tick is a failure', async () => {
  const t = fakeTimers();
  let release: (() => void) | null = null;
  const p = createPoller(() => new Promise<boolean>((res) => (release = () => res(true))), t.timers);
  p.start();
  await t.advance(30_000);
  p.stop();
  release!();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(t.pending(), 0);
  const t2 = fakeTimers();
  let n = 0;
  const q = createPoller(async () => {
    n++;
    throw new Error('x');
  }, t2.timers);
  q.start();
  await t2.advance(30_000);
  assert.equal(n, 1);
  await t2.advance(59_999);
  assert.equal(n, 1, 'backed off to 60 s');
  await t2.advance(1);
  assert.equal(n, 2);
  q.stop();
});

test('poller: stop() and start() clear a request that never answers, so it cannot block the new run', async () => {
  const t = fakeTimers();
  let n = 0;
  const p = createPoller(() => {
    n++;
    return n === 1 ? new Promise<boolean>(() => {}) : Promise.resolve(true);
  }, t.timers);
  p.start();
  await t.advance(30_000);
  assert.equal(p.busy(), true);
  p.stop();
  assert.equal(p.busy(), false);
  p.start();
  await t.advance(30_000);
  assert.equal(n, 2);
  p.stop();
});
