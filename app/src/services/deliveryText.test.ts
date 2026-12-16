import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deliveryText, deliveryUntil, deliveryWord, needsNewShape, penHeadline, penTally, profileFenceLine } from './deliveryText.ts';
import { deliveryOf, penDelivery, type DeliveryKey } from './delivery.ts';
import { createFmt, createT } from '../i18n/translate.ts';
import type { Collar, GeofenceSync } from '../types';

const NOW = Date.parse('2026-12-15T09:36:00Z');
const ru = createT('ru');
const kk = createT('kk');
const fmtRu = createFmt(ru, 'Asia/Aqtau', undefined, () => NOW);
const sync = (o: Partial<GeofenceSync> & { state: GeofenceSync['state'] }) => ({ configVersion: 3, appliedVersion: 3, appliedAt: '2026-12-15T09:20:00Z', removal: null, rejection: null, serverOnly: false, pendingReason: null, validUntil: '2026-12-28T00:00:00Z', ...o }) as GeofenceSync;

test('words: every state has a word and a sentence in ru and kk, none is empty or a raw key', () => {
  const keys: DeliveryKey[] = ['synced', 'pending', 'pendingPlain', 'changed', 'offline', 'notbuildable', 'expired', 'rejcrc', 'rejgeo', 'rejver', 'rejother', 'serveronly', 'notprepared', 'nofence', 'removal', 'removed', 'nodata'];
  for (const [t, label] of [[ru, 'ru'], [kk, 'kk']] as const) {
    const fmt = createFmt(t, 'Asia/Aqtau', undefined, () => NOW);
    for (const key of keys) {
      const info = { key, tone: 'wait' as const, at: '2026-12-15T09:10:00Z', until: null };
      assert.ok(deliveryWord(t, info).length > 3, `${label} ${key} word`);
      const text = deliveryText(t, fmt, info, NOW);
      assert.ok(text.length > 10 && !text.includes('{') && !text.includes('fence.'), `${label} ${key}: ${text}`);
    }
  }
});

test('words: the sentence never says the old border "acts": only "may act"', () => {
  for (const key of ['pending', 'changed', 'notbuildable', 'rejcrc', 'rejgeo', 'rejver', 'removal'] as const) {
    const text = deliveryText(ru, fmtRu, { key, tone: 'wait', at: null, until: null }, NOW);
    assert.match(text, /может действовать/, key);
  }
});

test('words: times are named in the sentence, with the farm clock', () => {
  const synced = deliveryOf(sync({ state: 'SYNCED' }), 'ONLINE', null, NOW);
  assert.equal(deliveryText(ru, fmtRu, synced, NOW), 'Ошейник подтвердил её 15 дек., 14:20.');
  const rej = deliveryOf(sync({ state: 'PENDING', rejection: { version: 1, reason: 'GEOMETRY', at: '2026-12-15T09:20:00Z' } }), 'ONLINE', null, NOW);
  assert.equal(deliveryText(ru, fmtRu, rej, NOW), 'Ошейник отклонил форму границы (15 дек., 14:20). Повтора не будет. В нём может действовать прежняя.');
  const off = deliveryOf(sync({ state: 'PENDING', pendingReason: 'NEW_VERSION' }), 'OFFLINE', '2026-12-15T09:22:00Z', NOW);
  assert.equal(deliveryText(ru, fmtRu, off, NOW), 'Ошейник не на связи 14 мин. Он получит границу, когда выйдет на связь.');
  const offNo = deliveryOf(sync({ state: 'PENDING', pendingReason: 'NEW_VERSION' }), 'OFFLINE', null, NOW);
  assert.equal(deliveryText(ru, fmtRu, offNo, NOW), 'Ошейник не на связи. Он получит границу, когда выйдет на связь.');
  const exp = deliveryOf(sync({ state: 'PENDING', pendingReason: 'EXPIRED', validUntil: '2026-12-15T04:10:00Z' }), 'ONLINE', null, NOW);
  assert.equal(deliveryText(ru, fmtRu, exp, NOW), 'Подтверждённая граница действовала до 15 дек., 09:10. Ошейник получит её заново, когда выйдет на связь.');
});

test('words: "valid until" only when less than a day is left', () => {
  const soon = deliveryOf(sync({ state: 'SYNCED', validUntil: '2026-12-16T04:00:00Z' }), 'ONLINE', null, NOW);
  assert.equal(deliveryUntil(ru, fmtRu, soon), 'Действует до 16 дек., 09:00.');
  assert.equal(deliveryUntil(ru, fmtRu, deliveryOf(sync({ state: 'SYNCED' }), 'ONLINE', null, NOW)), null);
});

test('profile line: only a deviation; confirmed, quiet and unknown write nothing', () => {
  const line = (s?: GeofenceSync, conn: 'ONLINE' | 'OFFLINE' = 'ONLINE') => profileFenceLine(ru, fmtRu, deliveryOf(s, conn, null, NOW), NOW);
  assert.equal(line(sync({ state: 'SYNCED' })), null);
  assert.equal(line(undefined), null);
  assert.equal(line(sync({ state: 'NO_FENCE' })), null);
  assert.equal(line(sync({ state: 'PENDING', pendingReason: 'NEW_VERSION' })), 'Новая граница ждёт ошейник');
  assert.equal(line(sync({ state: 'PENDING', pendingReason: 'NEW_VERSION' }), 'OFFLINE'), 'Новая граница ждёт ошейник');
  assert.equal(line(sync({ state: 'PENDING', rejection: { version: 1, reason: 'CRC', at: 'x' } })), 'Ошейник не принял границу');
  assert.equal(line(sync({ state: 'PENDING', pendingReason: 'NOT_BUILDABLE' })), 'Не помещается в ошейник');
});

test('the action "change the border" is offered where the shape is the problem', () => {
  const need = (s: GeofenceSync) => needsNewShape(deliveryOf(s, 'ONLINE', null, NOW));
  assert.equal(need(sync({ state: 'PENDING', pendingReason: 'NOT_BUILDABLE' })), true);
  assert.equal(need(sync({ state: 'PENDING', rejection: { version: 1, reason: 'GEOMETRY', at: 'x' } })), true);
  assert.equal(need(sync({ state: 'PENDING', rejection: { version: 1, reason: 'CRC', at: 'x' } })), false);
  assert.equal(need(sync({ state: 'SYNCED' })), false);
});

// ---- the pen's lines ------------------------------------------------------------------------------------------------------------

const collar = (id: string, s: GeofenceSync | undefined, status: Collar['status'] = 'ONLINE'): Collar => ({ deviceId: id, status, animalId: null, animalName: null, signalRssi: null, firmwareVersion: null, lastSeenAt: '2026-12-15T09:30:00Z', code: id, isDemo: false, controlMode: 'AUTO', positionSource: 'GPS', controlModeSince: null, controlModeExpiresAt: null, geofenceSync: s });
const pen = (cs: Collar[], extraAnimals = 0) => penDelivery([...cs.map((c, i) => ({ id: `a${i}`, name: `A${i}`, collarId: c.deviceId })), ...Array.from({ length: extraAnimals }, (_, i) => ({ id: `n${i}`, name: `N${i}`, collarId: null }))], cs, NOW);
const SYN = sync({ state: 'SYNCED' });
const PEND = sync({ state: 'PENDING', pendingReason: 'NEW_VERSION' });
const REJ = sync({ state: 'PENDING', rejection: { version: 1, reason: 'GEOMETRY', at: '2026-12-15T09:20:00Z' } });

test('pen lines: tally by kind (quiet norm, strong mix, red refusal)', () => {
  assert.deepEqual(penTally(ru, pen([collar('1', SYN), collar('2', SYN)])), { text: 'Граница в ошейниках: 2 из 2', tone: 'quiet' });
  assert.deepEqual(penTally(ru, pen([collar('1', SYN), collar('2', PEND)])), { text: 'Граница в ошейниках: 1 из 2', tone: 'strong' });
  assert.deepEqual(penTally(ru, pen([collar('1', SYN), collar('2', REJ)])), { text: 'Ошейник не принял границу: 1', tone: 'danger' });
  assert.deepEqual(penTally(ru, pen([collar('1', undefined)])), { text: 'Нет данных о границе в ошейниках', tone: 'quiet' });
  assert.equal(penTally(ru, pen([])), null);
  assert.equal(penTally(ru, penDelivery([{ id: 'a', name: 'A', collarId: 'c' }], null, NOW)), null, 'collars not loaded: nothing is claimed');
  assert.deepEqual(penTally(kk, pen([collar('1', SYN), collar('2', PEND)])), { text: 'Шекара қарғыбауларда: 1/2', tone: 'strong' });
});

test('pen lines: the headline is "N of M" with one honest sentence; never green words for a save alone', () => {
  const saved = penHeadline(ru, fmtRu, pen([1, 2, 3, 4, 5].map((i) => collar(String(i), sync({ state: 'PENDING', pendingReason: 'CONFIG_CHANGED' })))));
  assert.equal(saved?.title, 'Граница дошла до ошейников: 0 из 5');
  assert.match(saved?.sub ?? '', /сохранена на сервере, в ошейниках её пока нет/);
  const mixed = penHeadline(ru, fmtRu, pen([collar('1', SYN), collar('2', SYN), collar('3', SYN), collar('4', PEND), collar('5', PEND)]));
  assert.equal(mixed?.title, 'Граница дошла до ошейников: 3 из 5');
  assert.match(mixed?.sub ?? '', /Остальные получат границу/);
  const all = penHeadline(ru, fmtRu, pen([collar('1', SYN)]));
  assert.equal(all?.sub, 'Последний ошейник подтвердил её 15 дек., 14:20.');
  const old = penHeadline(ru, fmtRu, pen([collar('1', undefined), collar('2', undefined)]));
  assert.equal(old?.title, 'Нет данных о границе в ошейниках');
  assert.doesNotMatch(old?.sub ?? '', /подтвердил/);
  const some = penHeadline(ru, fmtRu, pen([collar('1', SYN), collar('2', undefined)]));
  assert.equal(some?.title, 'Граница дошла до ошейников: 1 из 2');
  assert.match(some?.sub ?? '', /не сообщил/);
  assert.equal(penHeadline(ru, fmtRu, penDelivery([{ id: 'a', name: 'A', collarId: 'c' }], null, NOW)), null);
  assert.equal(penHeadline(ru, fmtRu, pen([]))?.title, 'В загоне нет животных');
  for (const d of [pen([collar('1', SYN)]), pen([collar('1', PEND)]), pen([collar('1', REJ)]), pen([collar('1', undefined)]), pen([])]) {
    for (const t of [ru, kk]) { const h = penHeadline(t, fmtRu, d); assert.ok(h && !h.title.includes('pen.') && !h.sub.includes('pen.')); }
  }
});

test('a pen with waiting collars AND collars of unknown state never says "saved, not in the collars yet"', () => {
  const h = penHeadline(ru, fmtRu, pen([collar('1', PEND), collar('2', PEND), collar('3', undefined), collar('4', undefined)]));
  assert.ok(h && h.title.includes('0 из 4'));
  assert.equal(h.sub, ru('pen.sub.unknownSome'));
  assert.ok(!h.sub.includes('сохранена'));
});
