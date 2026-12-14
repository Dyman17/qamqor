import test from 'node:test';
import assert from 'node:assert/strict';
import { headlineWarning } from './hw.ts';
import { computeHeadline } from './positionsHeadline.ts';

const NOW = Date.parse('2026-12-14T12:00:00Z');
const old = new Date(NOW - 30 * 60000).toISOString();

test('headlineWarning: the "out of zone" fragment comes BEFORE "positions unknown"', () => {
  const h = computeHeadline([{ status: 'danger', collarId: 'c', penId: 'p', lastSeenAt: old }], null, [], NOW);
  const text = headlineWarning(h, ['Вне загона: 1']) as string;
  assert.ok(text.startsWith('Вне загона: 1.'), text);
  assert.ok(text.indexOf('Вне загона') < text.indexOf('Положение животных неизвестно'));
  assert.ok(!(headlineWarning(h) as string).includes('Вне загона'));
});
