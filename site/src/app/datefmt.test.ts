import test from 'node:test';
import assert from 'node:assert/strict';
import { fmtClock, fmtDateTime, fmtDayShort } from './datefmt.ts';

const D = new Date('2026-12-17T10:09:00Z');
const tz = { timeZone: 'Asia/Aqtau' }; // UTC+5

test('kk date-time is numeric and needs no month names', () => {
  assert.equal(fmtDateTime(D, 'kk', tz), '17.12.2026, 15:09');
});
test('kk short day is numeric', () => {
  assert.equal(fmtDayShort(D, 'kk', tz), '17.12');
});
test('kk clock is 24-hour', () => {
  assert.equal(fmtClock(D, 'kk', tz), '15:09');
});
test('midnight in kk is 00, not 24', () => {
  assert.equal(fmtDateTime(new Date('2026-12-17T19:05:00Z'), 'kk', tz), '18.12.2026, 00:05');
});
test('ru and en keep their month names', () => {
  assert.match(fmtDateTime(D, 'ru', tz), /2026/);
  assert.notEqual(fmtDayShort(D, 'ru', tz), '17.12');
  assert.match(fmtDayShort(D, 'en', tz), /Dec/);
});
