import test from 'node:test';
import assert from 'node:assert/strict';
import { alertPatchErrorText, alertPatchNeedsRefresh, cardErrorVisible } from './alertStatus.ts';

const apiErr = (status: number, message = 'x') => Object.assign(new Error(message), { status, code: 'CONFLICT' });

test('409 on a status change says the alert is already closed', () => {
  assert.equal(alertPatchErrorText(apiErr(409), 'Конфликт: такая запись уже существует'), 'Оповещение уже закрыто');
});

test('other errors keep the generic text', () => {
  assert.equal(alertPatchErrorText(apiErr(500), 'generic'), 'generic');
  assert.equal(alertPatchErrorText(new Error('offline'), 'generic'), 'generic');
  assert.equal(alertPatchErrorText(null, 'generic'), 'generic');
});

test('404 and 409 ask for a refresh, nothing else does', () => {
  assert.equal(alertPatchNeedsRefresh(apiErr(404)), true);
  assert.equal(alertPatchNeedsRefresh(apiErr(409)), true);
  assert.equal(alertPatchNeedsRefresh(apiErr(500)), false);
  assert.equal(alertPatchNeedsRefresh(new Error('x')), false);
});

test('a stored card error is hidden once the row status changed since the failure', () => {
  const e = { key: 'u/f', id: 'a1', text: 't', status: 'ACTIVE' };
  assert.equal(cardErrorVisible(e, 'u/f', { id: 'a1', status: 'ACTIVE' }), 't');
  assert.equal(cardErrorVisible(e, 'u/f', { id: 'a1', status: 'RESOLVED' }), null);
  assert.equal(cardErrorVisible(e, 'u/other', { id: 'a1', status: 'ACTIVE' }), null);
  assert.equal(cardErrorVisible(e, 'u/f', { id: 'a2', status: 'ACTIVE' }), null);
  assert.equal(cardErrorVisible(null, 'u/f', { id: 'a1', status: 'ACTIVE' }), null);
});
