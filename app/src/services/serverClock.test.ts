import test from 'node:test';
import assert from 'node:assert/strict';
import { createServerClock, SKEW_CLEAR_MS, SKEW_WARN_MS } from './serverClock.ts';
import { HttpCore } from './http.ts';

const hdr = (ms: number) => new Date(ms).toUTCString();

test('a phone that is right: the skew stays near zero, no warning', () => {
  const c = createServerClock(() => 1_000_000);
  c.observe(hdr(1_700_000_000_000), 1_699_999_999_900, 1_700_000_000_000);
  assert.ok(Math.abs(c.skewMs()) < 1500);
  assert.equal(c.wrong(), false);
});

test('a phone 10 minutes ahead: serverNow is 10 minutes behind the phone, the warning is on, listeners are told once', () => {
  let phone = 1_700_000_600_000; // 10 min ahead of the server below
  const c = createServerClock(() => phone);
  let told = 0;
  c.subscribe(() => told++);
  const server = 1_700_000_000_000;
  c.observe(hdr(server), phone - 200, phone);
  assert.ok(Math.abs(c.now() - (server + 500)) < 1500, `serverNow ${c.now() - server} ms from the server clock`);
  assert.equal(c.wrong(), true);
  assert.equal(told, 1);
  c.observe(hdr(server + 5000), phone + 5000 - 200, phone + 5000);
  assert.equal(told, 1, 'no second message while it stays wrong');
  phone += 60_000;
  assert.ok(Math.abs(c.now() - (server + 60_500)) < 2500, 'serverNow moves with the phone clock');
});

test('samples are smoothed; a slow answer or a bad header is ignored', () => {
  const c = createServerClock(() => 0);
  c.observe(hdr(0), 0, 0);
  const first = c.skewMs();
  c.observe(hdr(100_000), 0, 0); // one wild sample moves it only part of the way
  assert.ok(c.skewMs() > first && c.skewMs() < 100_000 * 0.5);
  const before = c.skewMs();
  c.observe('not a date', 0, 0);
  c.observe(hdr(5_000_000), 0, 60_000); // 60 s round trip: not trusted
  c.observe(null, 0, 0);
  assert.equal(c.skewMs(), before);
});

test('the warning threshold is two minutes', () => {
  const c = createServerClock(() => 10 * SKEW_WARN_MS);
  c.observe(hdr(10 * SKEW_WARN_MS - SKEW_WARN_MS + 5_000), 10 * SKEW_WARN_MS, 10 * SKEW_WARN_MS);
  assert.equal(c.wrong(), false);
  const d = createServerClock(() => 10 * SKEW_WARN_MS);
  d.observe(hdr(10 * SKEW_WARN_MS - SKEW_WARN_MS - 5_000), 10 * SKEW_WARN_MS, 10 * SKEW_WARN_MS);
  assert.equal(d.wrong(), true);
});

test('HttpCore feeds the clock from the Date header of an answer, also of an error answer', async () => {
  const clock = createServerClock();
  const server = Date.now() - 20 * 60_000; // the server is 20 minutes behind this machine
  const fetchFn = async () => new Response('{}', { status: 200, headers: { Date: hdr(server) } });
  const http = new HttpCore('http://x', fetchFn, 5000, clock);
  await http.requestFull('/a');
  assert.equal(clock.wrong(), true);
  assert.ok(clock.skewMs() < -19 * 60_000);
  const clock2 = createServerClock();
  const http2 = new HttpCore('http://x', async () => new Response('{}', { status: 404, headers: { Date: hdr(server) } }), 5000, clock2);
  await http2.requestFull('/a').catch(() => {});
  assert.equal(clock2.wrong(), true);
});

test('hysteresis: on above 120 s, stays on until below 90 s, then off', () => {
  const phone = 10_000_000;
  const c = createServerClock(() => phone);
  const at = (skew: number) => c.observe(hdr(phone + skew - 500), phone, phone); // rtt 0: sample = skew
  at(125_000);
  assert.equal(c.wrong(), true);
  for (let i = 0; i < 40; i++) at(100_000); // between the two lines: stays on
  assert.ok(c.skewMs() > SKEW_CLEAR_MS && c.skewMs() < SKEW_WARN_MS);
  assert.equal(c.wrong(), true);
  for (let i = 0; i < 40; i++) at(10_000);
  assert.equal(c.wrong(), false);
  for (let i = 0; i < 40; i++) at(110_000); // between the lines coming up: stays off
  assert.equal(c.wrong(), false);
});

test('the half round trip is capped at 1.5 s; a slow answer (over 3 s) counts only as the very first sample', () => {
  const phone = 20_000_000;
  const c = createServerClock(() => phone);
  c.observe(hdr(phone), phone - 9_000, phone); // first sample, rtt 9 s: used, correction capped (500 + 1.5 s, not 500 + 4.5 s)
  assert.equal(c.skewMs(), 2_000);
  const before = c.skewMs();
  c.observe(hdr(phone + 50_000), phone - 4_000, phone); // rtt 4 s, a sample exists: ignored
  assert.equal(c.skewMs(), before);
  c.observe(hdr(phone), phone - 2_000, phone); // rtt 2 s: used (correction 1 s)
  assert.notEqual(c.skewMs(), before);
});
