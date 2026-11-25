import test from 'node:test';
import assert from 'node:assert/strict';
import { getHerdEmptyState } from './herdEmptyState.ts';

test('an empty farm takes precedence over filters', () => {
  assert.equal(getHerdEmptyState(0, 0, 0), 'emptyHerd');
});

test('a search with no matches in the herd shows search copy', () => {
  assert.equal(getHerdEmptyState(3, 0, 0), 'noSearchMatches');
});

test('a status with no matches shows status copy', () => {
  assert.equal(getHerdEmptyState(3, 3, 0), 'noStatusMatches');
});

test('a status that removes all search matches shows status copy', () => {
  assert.equal(getHerdEmptyState(3, 1, 0), 'noStatusMatches');
});

test('visible animals suppress the empty state, including after clearing filters', () => {
  assert.equal(getHerdEmptyState(3, 2, 1), null);
  assert.equal(getHerdEmptyState(3, 3, 3), null);
});
