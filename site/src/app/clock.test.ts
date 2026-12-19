import test from 'node:test';
import assert from 'node:assert/strict';
import { clockSkewMs, nowMs, observeServerDate, resetClock } from './clock.ts';

const hdr = (ms: number) => new Date(ms).toUTCString();

test('without a Date header nothing changes', () => {
  resetClock();
  observeServerDate(null, Date.now());
  observeServerDate('garbage', Date.now());
  assert.equal(clockSkewMs(), 0);
});
test('a phone that is 5 minutes slow is corrected', () => {
  resetClock();
  const local = Date.now() - 300000;
  observeServerDate(hdr(Date.now()), local);
  assert.ok(Number.isFinite(nowMs()));
  assert.ok(clockSkewMs() > 290000 && clockSkewMs() < 310000);
});
test('cached responses are ignored', () => {
  resetClock();
  observeServerDate(hdr(Date.now() - 3600000), Date.now(), '120');
  assert.equal(clockSkewMs(), 0);
});
test('skew is smoothed, not jumped to', () => {
  resetClock();
  const t = Date.now();
  observeServerDate(hdr(t), t);
  const first = clockSkewMs();
  observeServerDate(hdr(t + 10000), t);
  const second = clockSkewMs();
  assert.ok(second > first && second < first + 10000);
});
