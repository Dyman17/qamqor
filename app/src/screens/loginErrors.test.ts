import test from 'node:test';
import assert from 'node:assert/strict';
import { errorTarget } from './loginErrors.ts';

test('credentials error goes under the first empty field', () => {
  assert.equal(errorTarget('login.err.credentials', { email: false, password: false }), 'email');
  assert.equal(errorTarget('login.err.credentials', { email: false, password: true }), 'email');
  assert.equal(errorTarget('login.err.credentials', { email: true, password: false }), 'password');
});

test('field errors go to their field, the rest to the form', () => {
  const f = { email: true, password: true };
  assert.equal(errorTarget('login.err.name', f), 'name');
  assert.equal(errorTarget('login.err.passwordShort', f), 'password');
  assert.equal(errorTarget('err.conflict.email', f), 'email');
  assert.equal(errorTarget('err.UNAUTHENTICATED', f), 'form');
  assert.equal(errorTarget('err.network', f), 'form');
  assert.equal(errorTarget('login.err.timeout', f), 'form');
});
