import { test } from 'node:test';
import assert from 'node:assert/strict';
import { combineMeta, freshnessOf, freshWords, relativeTimeAllowed, LIVE_MS, LOST_MS, type LoadMeta } from './freshness.ts';
import { createFmt, createT } from '../i18n/translate.ts';

const NOW = Date.parse('2026-12-15T09:36:00Z'); // 14:36 in Asia/Aqtau (+5)
const meta = (o: Partial<LoadMeta> = {}): LoadMeta => ({ okAt: NOW - 5000, failedSince: null, snapshotAt: null, hasData: true, ...o });

test('freshness: live only for a success younger than 60 s without a later failure', () => {
  assert.deepEqual(freshnessOf(meta({ okAt: NOW - 5000 }), NOW), { kind: 'live' });
  assert.deepEqual(freshnessOf(meta({ okAt: NOW - (LIVE_MS - 1) }), NOW), { kind: 'live' });
  assert.equal(freshnessOf(meta({ okAt: NOW - LIVE_MS }), NOW).kind, 'aging', 'a minute without a refresh is no longer "just now"');
});

test('freshness: aging after a failed refresh, lost after two minutes of failures', () => {
  const okAt = NOW - 300000;
  assert.deepEqual(freshnessOf(meta({ okAt, failedSince: NOW - 10000 }), NOW), { kind: 'aging', at: okAt });
  assert.deepEqual(freshnessOf(meta({ okAt, failedSince: NOW - (LOST_MS - 1) }), NOW), { kind: 'aging', at: okAt });
  assert.deepEqual(freshnessOf(meta({ okAt, failedSince: NOW - LOST_MS }), NOW), { kind: 'lost', at: okAt });
});

test('freshness: a snapshot names the time of its sync; nothing at all says nothing', () => {
  assert.deepEqual(freshnessOf(meta({ okAt: null, snapshotAt: NOW - 86400000, failedSince: NOW - 1000 }), NOW), { kind: 'snapshot', at: NOW - 86400000 });
  assert.deepEqual(freshnessOf(meta({ okAt: null, hasData: false }), NOW), { kind: 'none' });
  assert.deepEqual(freshnessOf(meta({ okAt: null }), NOW), { kind: 'none' }, 'data without a known success time is not described');
});

test('freshness: several loads are judged by the OLDEST success and the EARLIEST failure', () => {
  const m = combineMeta([meta({ okAt: NOW - 1000 }), meta({ okAt: NOW - 90000, failedSince: NOW - 50000 }), meta({ okAt: NOW - 2000 })]);
  assert.equal(m.okAt, NOW - 90000);
  assert.equal(m.failedSince, NOW - 50000);
  assert.equal(combineMeta([meta(), meta({ hasData: false, okAt: null })]).hasData, false, 'one list without data: no claim for the screen');
  assert.equal(combineMeta([meta({ snapshotAt: NOW - 5 }), meta({ snapshotAt: NOW - 9 })]).snapshotAt, NOW - 9);
});

test('freshness: relative times ("1 min ago") only while the screen is live', () => {
  assert.equal(relativeTimeAllowed({ kind: 'live' }), true);
  assert.equal(relativeTimeAllowed({ kind: 'none' }), true);
  for (const k of ['aging', 'lost', 'snapshot'] as const) assert.equal(relativeTimeAllowed({ kind: k, at: NOW }), false);
});

test('freshness words: ru and kk, the sheet line and the strip', () => {
  for (const [lang, live, at, lost] of [
    ['ru', 'Обновлено только что', 'Данные от 14:32', 'Нет связи · данные от 14:32'],
    ['kk', 'Жаңа ғана жаңартылды', 'Деректер: 14:32', 'Байланыс жоқ · деректер: 14:32'],
  ] as const) {
    const t = createT(lang);
    const fmt = createFmt(t, 'Asia/Aqtau', undefined, () => NOW);
    const at1432 = Date.parse('2026-12-15T09:32:00Z');
    assert.equal(freshWords({ kind: 'live' }, t, fmt, 'line'), live);
    assert.equal(freshWords({ kind: 'live' }, t, fmt, 'strip'), null, 'norm has no noise on lists');
    assert.equal(freshWords({ kind: 'aging', at: at1432 }, t, fmt, 'line'), at);
    assert.equal(freshWords({ kind: 'aging', at: at1432 }, t, fmt, 'strip'), at);
    assert.equal(freshWords({ kind: 'lost', at: at1432 }, t, fmt, 'line'), at, 'the sheet keeps the quiet words; the banner says "no connection"');
    assert.equal(freshWords({ kind: 'lost', at: at1432 }, t, fmt, 'strip'), lost);
    assert.equal(freshWords({ kind: 'none' }, t, fmt, 'line'), null);
  }
});

test('freshness words: another day carries the date; the format is the stamp', () => {
  const t = createT('ru');
  const fmt = createFmt(t, 'Asia/Aqtau', undefined, () => NOW);
  assert.equal(freshWords({ kind: 'snapshot', at: Date.parse('2026-12-14T13:40:00Z') }, t, fmt, 'line'), 'Данные от 14 дек., 18:40');
  assert.equal(fmt.stamp('2026-12-15T09:35:40Z'), 'только что');
  assert.equal(fmt.stamp('2026-12-15T09:32:00Z'), '14:32');
  assert.equal(fmt.stamp('2026-12-14T13:40:00Z'), '14 дек., 18:40');
  assert.equal(fmt.stamp('garbage'), '');
  assert.equal(fmt.stamp(null), '');
  assert.equal(fmt.date('2026-12-14T13:40:00Z'), '14 дек.');
  assert.equal(fmt.date('x'), '');
});
