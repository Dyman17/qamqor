import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveAlertPane, eventPlace } from './alertView.ts';
import type { AlertItem } from '../types/index.ts';

const a = (id: string, over: Partial<AlertItem> = {}): AlertItem => ({ id, type: 'GEOFENCE_BREACH', severity: 'CRITICAL', status: 'ACTIVE', animalId: 'x', animalName: 'Н', penName: null, message: '', lat: null, lng: null, createdAt: '2026-01-01T00:00:00Z', isRead: false, isDemo: false, ...over });

test('no selection is an empty pane, never a random event', () => {
  assert.equal(resolveAlertPane(null, [a('1')], null, true, false).kind, 'empty');
});
test('the selected event is read from the records, so its new status shows after accept', () => {
  const p = resolveAlertPane('1', [a('1', { status: 'ACKNOWLEDGED' })], a('1'), true, false);
  assert.equal(p.kind, 'live');
  assert.equal(p.kind === 'live' && p.item.status, 'ACKNOWLEDGED');
});
test('an event missing after a finished read is stale and read-only; while reading it is not', () => {
  assert.equal(resolveAlertPane('1', [a('2')], a('1'), true, false).kind, 'stale');
  assert.equal(resolveAlertPane('1', [], a('1'), true, true).kind, 'live');
  assert.equal(resolveAlertPane('1', [], a('1'), false, false).kind, 'live');
});
test('a remembered copy of another event is never used', () => {
  assert.equal(resolveAlertPane('1', [], a('2'), true, false).kind, 'empty');
});
test('the event place is its own coordinates, validated; null is no place', () => {
  assert.deepEqual(eventPlace({ lat: 43.6, lng: 51.1 }), { lat: 43.6, lng: 51.1 });
  assert.equal(eventPlace({ lat: null, lng: null }), null);
  assert.equal(eventPlace({ lat: 91, lng: 0 }), null);
  assert.equal(eventPlace({ lat: Number.NaN, lng: 0 }), null);
});
