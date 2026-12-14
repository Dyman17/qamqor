import { test } from 'node:test';
import assert from 'node:assert/strict';
import { errorText, errorTx } from './errors.ts';
import { createT } from '../i18n/translate.ts';
import { ru } from '../i18n/ru.ts';
import { kk } from '../i18n/kk.ts';

const api = (status: number, code: string, message = 'server text') => Object.assign(new Error(message), { status, code });

test('a known code is localized in both languages', () => {
  assert.equal(errorText(api(401, 'UNAUTHENTICATED'), createT('ru')), ru['err.UNAUTHENTICATED']);
  assert.equal(errorText(api(401, 'UNAUTHENTICATED'), createT('kk')), kk['err.UNAUTHENTICATED']);
  for (const code of ['FORBIDDEN_ROLE', 'FORBIDDEN_FARM', 'NOT_FOUND', 'CONFLICT', 'RATE_LIMITED', 'VALIDATION']) {
    assert.equal(errorTx(api(400, code)).k, `err.${code}`);
  }
});

test('an unknown code shows the localized generic line, never the raw server message', () => {
  for (const lang of ['ru', 'kk'] as const) {
    const text = errorText(api(500, 'SOMETHING_NEW', 'Внутренняя ошибка: секрет'), createT(lang));
    assert.equal(text, createT(lang)('err.generic'));
    assert.ok(!text.includes('секрет'));
  }
  assert.equal(errorTx(api(502, 'HTTP_502')).k, 'err.generic');
});

test('a failure that is not an HTTP answer is "no connection"', () => {
  assert.equal(errorTx(new TypeError('Network request failed')).k, 'err.network');
  assert.equal(errorTx(undefined).k, 'err.network');
  assert.equal(errorTx(null).k, 'err.network');
});

test('the server codes UNAVAILABLE, PAYLOAD_TOO_LARGE and CMD_SEQ_EXHAUSTED have their own texts', () => {
  for (const code of ['UNAVAILABLE', 'PAYLOAD_TOO_LARGE', 'CMD_SEQ_EXHAUSTED']) {
    assert.equal(errorTx(api(503, code)).k, `err.${code}`);
    for (const lang of ['ru', 'kk'] as const) {
      assert.notEqual(errorText(api(503, code), createT(lang)), createT(lang)('err.generic'), `${lang} ${code}`);
    }
  }
});

test('the general CONFLICT text is neutral: it does not claim that something already exists', () => {
  assert.ok(!/уже/i.test(ru['err.CONFLICT']), ru['err.CONFLICT']);
  assert.equal(errorTx(api(409, 'CONFLICT')).k, 'err.CONFLICT');
});

test('a CONFLICT gets a specific text only where the screen knows what conflicted', () => {
  const cases = { tag: 'err.conflict.tag', collarCode: 'err.conflict.collarCode', collarBound: 'err.conflict.collarBound', email: 'err.conflict.email' } as const;
  for (const [ctx, key] of Object.entries(cases)) assert.equal(errorTx(api(409, 'CONFLICT'), ctx as keyof typeof cases).k, key);
  // the context never changes other codes
  assert.equal(errorTx(api(404, 'NOT_FOUND'), 'tag').k, 'err.NOT_FOUND');
  assert.equal(errorTx(new TypeError('x'), 'tag').k, 'err.network');
});

test('LORA_TEST_NOT_SUPPORTED has its own text in both languages and does not suggest retrying', () => {
  assert.equal(errorTx(api(409, 'LORA_TEST_NOT_SUPPORTED')).k, 'err.LORA_TEST_NOT_SUPPORTED');
  for (const lang of ['ru', 'kk'] as const) {
    const text = errorText(api(409, 'LORA_TEST_NOT_SUPPORTED'), createT(lang));
    assert.notEqual(text, createT(lang)('err.generic'));
    assert.notEqual(text, createT(lang)('err.CONFLICT')); // not the generic "refresh and retry"
  }
  assert.ok(!/повторите|ещё раз/i.test(ru['err.LORA_TEST_NOT_SUPPORTED'].replace('Повторять не нужно', '')));
});

test('the contextual conflict texts name every possible cause instead of asserting one', () => {
  // a 409 on adding an animal can be a taken tag or the animal limit; on binding it can be a bound collar, a collar on the animal, or a mixed mode
  assert.match(ru['err.conflict.tag'], /бирка/);
  assert.match(ru['err.conflict.tag'], /лимит/);
  assert.match(ru['err.conflict.collarBound'], /у животного уже есть ошейник/);
  assert.match(ru['err.conflict.collarBound'], /уже привязан/);
});
