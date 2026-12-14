import test from 'node:test';
import assert from 'node:assert/strict';
import { bindPanelState } from './bindPanel.ts';

test('first load: spinner, not "no free collars"', () => {
  assert.deepEqual(bindPanelState({ loading: true, hasData: false, failed: false, freeCount: 0 }), { kind: 'loading' });
});

test('refresh with a cached EMPTY list is loading, not "no free collars"', () => {
  assert.deepEqual(bindPanelState({ loading: true, hasData: true, failed: false, freeCount: 0 }), { kind: 'loading' });
});

test('refresh with cached collars keeps them visible but not actionable', () => {
  assert.deepEqual(bindPanelState({ loading: true, hasData: true, failed: false, freeCount: 2 }), { kind: 'list', disabled: true });
});

test('a failed refresh shows the error and no stale assign buttons, with or without a cache', () => {
  assert.deepEqual(bindPanelState({ loading: false, hasData: true, failed: true, freeCount: 2 }), { kind: 'error' });
  assert.deepEqual(bindPanelState({ loading: false, hasData: true, failed: true, freeCount: 0 }), { kind: 'error' });
  assert.deepEqual(bindPanelState({ loading: false, hasData: false, failed: true, freeCount: 0 }), { kind: 'error' });
});

test('a retry after a failure shows the spinner, not the old cached list', () => {
  assert.deepEqual(bindPanelState({ loading: true, hasData: true, failed: true, freeCount: 2 }), { kind: 'loading' });
});

test('empty is said only after a finished, successful load', () => {
  assert.deepEqual(bindPanelState({ loading: false, hasData: true, failed: false, freeCount: 0 }), { kind: 'empty' });
  assert.deepEqual(bindPanelState({ loading: false, hasData: true, failed: false, freeCount: 1 }), { kind: 'list', disabled: false });
});
