import test from 'node:test';
import assert from 'node:assert/strict';
import { alertPatchErrorTx, alertPatchNeedsRefresh, cardErrorVisible } from './alertStatus.ts';
import { createT, txText } from '../i18n/translate.ts';

const apiErr = (status: number, code = 'CONFLICT') => Object.assign(new Error('x'), { status, code });

test('409 on a status change says the alert is already closed (unchanged Russian wording)', () => {
  assert.equal(txText(createT('ru'), alertPatchErrorTx(apiErr(409))), 'Оповещение уже закрыто');
  assert.notEqual(txText(createT('kk'), alertPatchErrorTx(apiErr(409))), 'Оповещение уже закрыто');
});

test('other errors keep the message of their code', () => {
  assert.equal(txText(createT('ru'), alertPatchErrorTx(apiErr(500, 'RATE_LIMITED'))), 'Слишком много запросов, попробуйте позже');
  assert.deepEqual(alertPatchErrorTx(apiErr(500, 'NEW_CODE')), { k: 'err.generic' });
  assert.deepEqual(alertPatchErrorTx(new Error('offline')), { k: 'err.network' });
  assert.deepEqual(alertPatchErrorTx(null), { k: 'err.network' });
});

test('404 and 409 ask for a refresh, nothing else does', () => {
  assert.equal(alertPatchNeedsRefresh(apiErr(404)), true);
  assert.equal(alertPatchNeedsRefresh(apiErr(409)), true);
  assert.equal(alertPatchNeedsRefresh(apiErr(500)), false);
  assert.equal(alertPatchNeedsRefresh(new Error('x')), false);
});

test('a stored card error is hidden once the row status changed since the failure', () => {
  const t = { k: 'err.generic' } as const;
  const e = { key: 'u/f', id: 'a1', text: t, status: 'ACTIVE' };
  assert.equal(cardErrorVisible(e, 'u/f', { id: 'a1', status: 'ACTIVE' }), t);
  assert.equal(cardErrorVisible(e, 'u/f', { id: 'a1', status: 'RESOLVED' }), null);
  assert.equal(cardErrorVisible(e, 'u/other', { id: 'a1', status: 'ACTIVE' }), null);
  assert.equal(cardErrorVisible(e, 'u/f', { id: 'a2', status: 'ACTIVE' }), null);
  assert.equal(cardErrorVisible(null, 'u/f', { id: 'a1', status: 'ACTIVE' }), null);
});
