import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldClearSession } from './session-guard.ts';

test('401 for the current token clears the session', () => assert.equal(shouldClearSession('t1', 't1'), true));
test('401 for a replaced token does not clear the session', () => assert.equal(shouldClearSession('old', 'new'), false));
test('401 for a request sent without a token does not clear anything', () => {
  assert.equal(shouldClearSession(null, 'new'), false);
  assert.equal(shouldClearSession(undefined, null), false);
});
test('token already cleared: nothing to clear', () => assert.equal(shouldClearSession('old', null), false));
