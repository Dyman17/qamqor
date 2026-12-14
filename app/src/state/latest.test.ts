import test from 'node:test';
import assert from 'node:assert/strict';
import { createLatest } from './latest.ts';

// the pattern used by SessionProvider.refreshMode: a settings answer is applied only while its token is current
function makeSession() {
  const latest = createLatest();
  const state = { farm: 'A', tz: null as string | null, mode: 'REAL', worker: false };
  const refresh = (farm: string, answer: Promise<{ tz: string; mode: string; worker: boolean }>) => {
    const current = latest.begin();
    return answer.then((f) => {
      if (!current()) return;
      state.tz = f.tz;
      state.mode = f.mode;
      state.worker = f.worker;
    });
  };
  const switchTo = (farm: string) => {
    latest.invalidate();
    state.farm = farm;
    state.tz = null;
    state.mode = 'REAL';
    state.worker = false;
  };
  return { state, refresh, switchTo };
}

test('a late answer for farm A does not overwrite farm B after the switch', async () => {
  const s = makeSession();
  let resolveA!: (v: { tz: string; mode: string; worker: boolean }) => void;
  const a = s.refresh('A', new Promise((res) => (resolveA = res)));
  s.switchTo('B');
  const b = s.refresh('B', Promise.resolve({ tz: 'Asia/Almaty', mode: 'AUTO', worker: false }));
  await b;
  resolveA({ tz: 'Asia/Aqtau', mode: 'MANUAL', worker: true });
  await a;
  assert.deepEqual(s.state, { farm: 'B', tz: 'Asia/Almaty', mode: 'AUTO', worker: false });
});

test('a late answer for farm A is dropped even when B has not answered yet', async () => {
  const s = makeSession();
  const a = s.refresh('A', new Promise((res) => setTimeout(() => res({ tz: 'Asia/Aqtau', mode: 'MANUAL', worker: true }), 5)));
  s.switchTo('B');
  await a;
  assert.deepEqual(s.state, { farm: 'B', tz: null, mode: 'REAL', worker: false });
});

test('the newest refresh of the same farm wins over an older slower one', async () => {
  const s = makeSession();
  const first = s.refresh('A', new Promise((res) => setTimeout(() => res({ tz: 'old', mode: 'REAL', worker: false }), 5)));
  const second = s.refresh('A', Promise.resolve({ tz: 'new', mode: 'AUTO', worker: false }));
  await Promise.all([first, second]);
  assert.equal(s.state.tz, 'new');
});
