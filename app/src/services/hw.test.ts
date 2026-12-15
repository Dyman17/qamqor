import test from 'node:test';
import assert from 'node:assert/strict';
import { alertDetail, headlineWarning } from './hw.ts';
import { computeHeadline } from './positionsHeadline.ts';
import { createFmt, createT } from '../i18n/translate.ts';
import { ru } from '../i18n/ru.ts';
import { kk } from '../i18n/kk.ts';

const NOW = Date.parse('2026-12-14T12:00:00Z');
const old = new Date(NOW - 30 * 60000).toISOString();
const tRu = createT('ru');
const fRu = createFmt(tRu, 'Asia/Aqtau', undefined, () => NOW);
const tKk = createT('kk');
const fKk = createFmt(tKk, 'Asia/Aqtau', undefined, () => NOW);

test('headlineWarning: the "out of zone" fragment comes BEFORE "positions unknown"', () => {
  const h = computeHeadline([{ status: 'danger', collarId: 'c', penId: 'p', lastSeenAt: old }], null, [], NOW);
  const text = headlineWarning(h, [tRu('headline.outside', { n: 1 })], tRu, fRu) as string;
  assert.ok(text.startsWith('Вне загона: 1.'), text);
  assert.ok(text.indexOf('Вне загона') < text.indexOf('Положение животных неизвестно'));
  assert.ok(!(headlineWarning(h, [], tRu, fRu) as string).includes('Вне загона'));
});

test('headlineWarning: unchanged Russian wording, dates in the farm time zone', () => {
  const h = computeHeadline([{ status: 'ok', collarId: 'c', penId: 'p', lastSeenAt: old }], [{ name: 'Север', linkStatus: 'OFFLINE', lastHeartbeatAt: old }], [], NOW);
  const text = headlineWarning(h, [], tRu, fRu) as string;
  assert.equal(text, 'Положение животных неизвестно или устарело. База «Север» не на связи с 14 дек., 16:30. Нет свежих данных от ошейников: 1.');
});

test('headlineWarning: partial confirmation, both languages', () => {
  const h = computeHeadline([
    { status: 'ok', collarId: 'c', penId: 'p', lastSeenAt: new Date(NOW).toISOString() },
    { status: 'ok', collarId: null, penId: null, lastSeenAt: null },
  ], null, [], NOW);
  assert.equal(headlineWarning(h, [], tRu, fRu), 'Подтверждено на месте: 1 из 2. Без ошейника: 1.');
  const kkText = headlineWarning(h, [], tKk, fKk) as string;
  assert.ok(kkText.startsWith(kk['headline.confirmed'].replace('{confirmed}', '1').replace('{total}', '2')));
});

test('headlineWarning: nothing to warn about -> null (no reassurance of its own)', () => {
  const h = computeHeadline([{ status: 'ok', collarId: 'c', penId: 'p', lastSeenAt: new Date(NOW).toISOString() }], [], [], NOW);
  assert.equal(headlineWarning(h, [], tRu, fRu), null);
  assert.equal(headlineWarning(h, [], tKk, fKk), null);
  assert.ok(ru['headline.unknown'].length > 0);
});

test('alert titles and base labels: every known type has a title in both languages, an unknown one a neutral line', async () => {
  const { KNOWN_ALERT_TYPES, alertTitle, backhaulLabel, gatewayLinkLabel } = await import('./hw.ts');
  assert.equal(KNOWN_ALERT_TYPES.length, 11);
  for (const t of [tRu, tKk]) {
    const titles = KNOWN_ALERT_TYPES.map((x) => alertTitle(t, x));
    assert.equal(new Set(titles).size, titles.length, 'titles must be distinct');
    assert.equal(alertTitle(t, 'FROM_THE_FUTURE'), t('alertType.other'));
    assert.ok(!alertTitle(t, 'FROM_THE_FUTURE').includes('FROM_THE_FUTURE'));
  }
  assert.equal(alertTitle(tRu, 'GEOFENCE_BREACH'), 'Вышло за границу');
  assert.equal(backhaulLabel(tRu, 'CELL'), 'Сотовая сеть');
  assert.equal(backhaulLabel(tRu, 'SOMETHING' as never), 'Не определён');
  assert.equal(backhaulLabel(tRu, null), '—');
  assert.equal(gatewayLinkLabel(tRu, 'NEVER_SEEN'), 'Ещё не выходила на связь');
  assert.equal(gatewayLinkLabel(tKk, 'WEIRD'), tKk('gw.link.unknown'));
});

// ---- the line under an alert title ---------------------------------------------------------------------------------

const baseAlert = {
  id: '1', type: 'GATEWAY_OFFLINE', severity: 'CRITICAL', status: 'ACTIVE', animalId: null, animalName: null, penName: null,
  message: 'Потеряна база «Север»: состояние её ошейников неизвестно.', lat: null, lng: null, createdAt: old, isRead: false, isDemo: false,
} as const;

test('alertDetail: animal and pen come first', () => {
  const a = { ...baseAlert, type: 'GEOFENCE_BREACH', animalName: 'Бурёнка', penName: 'Север' } as const;
  assert.equal(alertDetail(tRu, fRu, 'ru', a), 'Бурёнка · Север');
  assert.equal(alertDetail(tKk, fKk, 'kk', a), 'Бурёнка · Север');
});

test('alertDetail: a base alert with the base name is worded from the fields, in both languages', () => {
  const a = { ...baseAlert, gatewayName: 'Север', gatewayLastSeenAt: '2026-12-14T11:00:00Z' } as const;
  assert.equal(alertDetail(tRu, fRu, 'ru', a), 'Север не на связи');
  const kkText = alertDetail(tKk, fKk, 'kk', a);
  assert.ok(kkText.includes('Север') && !kkText.includes('16:00'), kkText);
  assert.ok(!/[а-яА-Я]{3,}.*база/i.test(kkText));
});

test('alertDetail: no last-seen time means no last-seen part', () => {
  const a = { ...baseAlert, gatewayName: 'Север', gatewayLastSeenAt: null } as const;
  assert.equal(alertDetail(tRu, fRu, 'ru', a), 'Север не на связи');
});

test('alertDetail: a name that already says "База" is not wrapped again', () => {
  const a = { ...baseAlert, gatewayName: 'База «Кошара»', gatewayLastSeenAt: '2026-12-14T11:00:00Z' } as const;
  assert.equal(alertDetail(tRu, fRu, 'ru', a), 'База «Кошара» не на связи');
});

test('alertDetail without animal, pen and base name: ru shows the server message, kk never shows raw Russian', () => {
  assert.equal(alertDetail(tRu, fRu, 'ru', baseAlert), baseAlert.message);
  assert.equal(alertDetail(tKk, fKk, 'kk', baseAlert), '');
});

test('alertDetail: a restored base is worded too', () => {
  const a = { ...baseAlert, type: 'GATEWAY_RESTORED', gatewayName: 'Север' } as const;
  assert.equal(alertDetail(tRu, fRu, 'ru', a), 'Север снова на связи');
});
