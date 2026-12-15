import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deliveryOf, penDelivery, type DeliveryKey } from './delivery.ts';
import type { Collar, GeofenceSync } from '../types';

const NOW = Date.parse('2026-12-15T14:36:00Z');
const base = { configVersion: 3, appliedVersion: 3, appliedAt: '2026-12-15T14:20:00Z', removal: null, rejection: null, serverOnly: false };
const sync = (o: Partial<GeofenceSync> & { state: GeofenceSync['state'] }): GeofenceSync => ({ ...base, pendingReason: null, validUntil: '2026-12-28T00:00:00Z', ...o }) as GeofenceSync;
const key = (s: GeofenceSync | undefined | null, conn?: 'ONLINE' | 'OFFLINE' | 'UNASSIGNED') => deliveryOf(s, conn, null, NOW).key;

test('delivery: the 15 states of next.md section 2, one by one', () => {
  const cases: Array<[DeliveryKey, GeofenceSync | undefined, 'ONLINE' | 'OFFLINE' | undefined]> = [
    ['synced', sync({ state: 'SYNCED' }), 'ONLINE'],
    ['pending', sync({ state: 'PENDING', pendingReason: 'NEW_VERSION' }), 'ONLINE'],
    ['changed', sync({ state: 'PENDING', pendingReason: 'CONFIG_CHANGED' }), 'ONLINE'],
    ['offline', sync({ state: 'PENDING', pendingReason: 'NEW_VERSION' }), 'OFFLINE'],
    ['notbuildable', sync({ state: 'PENDING', pendingReason: 'NOT_BUILDABLE' }), 'ONLINE'],
    ['expired', sync({ state: 'PENDING', pendingReason: 'EXPIRED' }), 'ONLINE'],
    ['rejcrc', sync({ state: 'PENDING', pendingReason: 'NEW_VERSION', rejection: { version: 4, reason: 'CRC', at: '2026-12-15T14:20:00Z' } }), 'ONLINE'],
    ['rejcrc', sync({ state: 'PENDING', rejection: { version: 4, reason: 'LENGTH', at: '2026-12-15T14:20:00Z' } }), 'ONLINE'],
    ['rejgeo', sync({ state: 'PENDING', rejection: { version: 4, reason: 'GEOMETRY', at: '2026-12-15T14:20:00Z' } }), 'ONLINE'],
    ['rejver', sync({ state: 'PENDING', rejection: { version: 4, reason: 'VERSION', at: '2026-12-15T14:20:00Z' } }), 'ONLINE'],
    ['serveronly', sync({ state: 'NOT_PREPARED', serverOnly: true }), 'ONLINE'],
    ['notprepared', sync({ state: 'NOT_PREPARED' }), 'ONLINE'],
    ['nofence', sync({ state: 'NO_FENCE' }), 'ONLINE'],
    ['removal', sync({ state: 'NO_FENCE', removal: 'PENDING' }), 'ONLINE'],
    ['removed', sync({ state: 'NO_FENCE', removal: 'CONFIRMED' }), 'ONLINE'],
    ['nodata', undefined, 'ONLINE'],
  ];
  for (const [k, s, conn] of cases) assert.equal(key(s, conn), k, `${k}: ${JSON.stringify(s)}`);
});

test('delivery: green only for SYNCED that carries BOTH new fields (an old server never gets green)', () => {
  const oldShape = { state: 'SYNCED', configVersion: 3, appliedVersion: 3, appliedAt: '2026-12-15T14:20:00Z', removal: null, rejection: null, serverOnly: false } as GeofenceSync;
  assert.equal(key(oldShape), 'nodata', 'no pendingReason / validUntil: version equality proves nothing');
  const onlyReason = { ...oldShape, pendingReason: null } as GeofenceSync;
  assert.equal(key(onlyReason), 'nodata', 'one of the two fields is missing');
  assert.equal(key(sync({ state: 'SYNCED' })), 'synced');
  assert.equal(key(sync({ state: 'SYNCED', validUntil: null })), 'synced', 'null = the server does not know the end; the key is there');
});

test('delivery: a PENDING without the new fields is a plain wait, never a claim about a new version', () => {
  const old = { state: 'PENDING', configVersion: 4, appliedVersion: 3, appliedAt: null } as GeofenceSync;
  assert.equal(key(old, 'ONLINE'), 'pendingPlain');
  assert.equal(key(old, 'OFFLINE'), 'offline');
});

test('delivery: SYNCED whose validUntil has passed is expired, not green', () => {
  assert.equal(key(sync({ state: 'SYNCED', validUntil: '2026-12-15T14:00:00Z' })), 'expired');
  assert.equal(key(sync({ state: 'SYNCED', validUntil: 'not a date' })), 'synced');
});

test('delivery: SYNCED with a reason is contradictory: not green', () => {
  assert.equal(key(sync({ state: 'SYNCED', pendingReason: 'NEW_VERSION' })), 'pendingPlain');
});

test('delivery: a rejection outranks the state; an unknown reason is still a rejection', () => {
  assert.equal(key(sync({ state: 'SYNCED', rejection: { version: 1, reason: 'CRC', at: 'x' } })), 'rejcrc');
  assert.equal(key(sync({ state: 'PENDING', rejection: { version: 1, reason: 'WHATEVER' as never, at: 'x' } })), 'rejother');
});

test('delivery: garbage in the field is "no data"', () => {
  assert.equal(key(null), 'nodata');
  assert.equal(key('x' as never), 'nodata');
  assert.equal(key({ state: 'SOMETHING' } as never), 'nodata');
});

test('delivery: details carried with the state', () => {
  const syncedSoon = deliveryOf(sync({ state: 'SYNCED', validUntil: '2026-12-16T10:00:00Z' }), 'ONLINE', null, NOW);
  assert.equal(syncedSoon.until, '2026-12-16T10:00:00Z', 'less than a day left: shown');
  assert.equal(syncedSoon.at, '2026-12-15T14:20:00Z');
  const far = deliveryOf(sync({ state: 'SYNCED' }), 'ONLINE', null, NOW);
  assert.equal(far.until, null, 'a fortnight left: not shown');
  const off = deliveryOf(sync({ state: 'PENDING', pendingReason: 'NEW_VERSION' }), 'OFFLINE', '2026-12-15T14:22:00Z', NOW);
  assert.equal(off.at, '2026-12-15T14:22:00Z', 'offline: since the last packet');
  const rej = deliveryOf(sync({ state: 'PENDING', rejection: { version: 1, reason: 'GEOMETRY', at: '2026-12-15T14:20:00Z' } }), 'ONLINE', null, NOW);
  assert.equal(rej.at, '2026-12-15T14:20:00Z');
});

test('delivery: tones are colour, icon and the green rule in one place', () => {
  const tone = (s?: GeofenceSync) => deliveryOf(s, 'ONLINE', null, NOW).tone;
  assert.equal(tone(sync({ state: 'SYNCED' })), 'ok');
  for (const [s, t] of [
    [sync({ state: 'PENDING', pendingReason: 'NEW_VERSION' }), 'wait'],
    [sync({ state: 'PENDING', pendingReason: 'NOT_BUILDABLE' }), 'danger'],
    [sync({ state: 'PENDING', pendingReason: 'EXPIRED' }), 'warning'],
    [sync({ state: 'NO_FENCE', removal: 'PENDING' }), 'warning'],
    [sync({ state: 'NOT_PREPARED', serverOnly: true }), 'quiet'],
    [undefined, 'unknown'],
  ] as const) assert.equal(tone(s), t);
  // nothing but a confirmed SYNCED may be 'ok'
  for (const s of [sync({ state: 'PENDING' }), sync({ state: 'NO_FENCE' }), sync({ state: 'NOT_PREPARED' }), undefined]) assert.notEqual(tone(s), 'ok');
});

// ---- the pen --------------------------------------------------------------------------------------------------------------------

const collar = (id: string, s: GeofenceSync | undefined, status: Collar['status'] = 'ONLINE'): Collar => ({ deviceId: id, status, animalId: null, animalName: null, signalRssi: null, firmwareVersion: null, lastSeenAt: '2026-12-15T14:30:00Z', code: id, isDemo: false, controlMode: 'AUTO', positionSource: 'GPS', controlModeSince: null, controlModeExpiresAt: null, geofenceSync: s });
const an = (id: string, collarId: string | null) => ({ id, name: `A-${id}`, collarId });
const SYN = sync({ state: 'SYNCED' });
const PEND = sync({ state: 'PENDING', pendingReason: 'NEW_VERSION' });
const REJ = sync({ state: 'PENDING', rejection: { version: 2, reason: 'GEOMETRY', at: '2026-12-15T14:20:00Z' } });
const agg = (animals: ReturnType<typeof an>[], cs: Collar[] | null) => penDelivery(animals, cs, NOW);

test('pen: 3 of 5, the two others wait (mixed group)', () => {
  const cs = [collar('c1', SYN), collar('c2', SYN), collar('c3', SYN), collar('c4', PEND), collar('c5', PEND, 'OFFLINE')];
  const r = agg(cs.map((c, i) => an(String(i + 1), c.deviceId)), cs);
  assert.equal(r.total, 5);
  assert.equal(r.confirmed, 3);
  assert.equal(r.waiting.length, 2);
  assert.equal(r.kind, 'wait');
  assert.deepEqual(r.waiting.map((w) => w.info.key), ['pending', 'offline']);
  assert.equal(r.confirmedRows.length, 3);
});

test('pen: saved just now, nothing confirmed yet: 0 of 5 and never green', () => {
  const cs = [1, 2, 3, 4, 5].map((i) => collar(`c${i}`, sync({ state: 'PENDING', pendingReason: 'CONFIG_CHANGED' })));
  const r = agg(cs.map((c, i) => an(String(i), c.deviceId)), cs);
  assert.equal(r.confirmed, 0);
  assert.equal(r.total, 5);
  assert.equal(r.kind, 'wait');
});

test('pen: all confirmed is the only green', () => {
  const cs = [collar('c1', SYN), collar('c2', SYN)];
  const r = agg(cs.map((c, i) => an(String(i), c.deviceId)), cs);
  assert.equal(r.kind, 'ok');
  assert.equal(r.confirmed, 2);
});

test('pen: a rejection makes the whole pen a problem and is counted', () => {
  const cs = [collar('c1', SYN), collar('c2', REJ), collar('c3', PEND)];
  const r = agg(cs.map((c, i) => an(String(i), c.deviceId)), cs);
  assert.equal(r.kind, 'bad');
  assert.equal(r.rejected, 1);
  assert.equal(r.waiting.length, 2);
});

test('pen: animals without a collar and server-only collars are NOT in the N of M', () => {
  const cs = [collar('c1', SYN), collar('c2', sync({ state: 'NOT_PREPARED', serverOnly: true }))];
  const r = agg([an('1', 'c1'), an('2', 'c2'), an('3', null)], cs);
  assert.equal(r.total, 1);
  assert.equal(r.confirmed, 1);
  assert.equal(r.noCollar, 1);
  assert.equal(r.serverOnly, 1);
  assert.equal(r.kind, 'ok');
});

test('pen: an old server (no fields at all) is honest unknown: no number is claimed', () => {
  const cs = [collar('c1', undefined), collar('c2', { state: 'SYNCED', configVersion: 1, appliedVersion: 1, appliedAt: null } as GeofenceSync)];
  const r = agg([an('1', 'c1'), an('2', 'c2')], cs);
  assert.equal(r.kind, 'unknown');
  assert.equal(r.confirmed, 0);
  assert.equal(r.unknown.length, 2);
  assert.equal(r.waiting.length, 0);
});

test('pen: unknown mixed with confirmed stays a conservative count, kind unknown', () => {
  const cs = [collar('c1', SYN), collar('c2', undefined)];
  const r = agg(cs.map((c, i) => an(String(i), c.deviceId)), cs);
  assert.equal(r.kind, 'unknown');
  assert.equal(r.confirmed, 1);
  assert.equal(r.total, 2);
});

test('pen: a collar missing from the list is unknown, not confirmed', () => {
  const r = agg([an('1', 'ghost')], [collar('c1', SYN)]);
  assert.equal(r.unknown.length, 1);
  assert.equal(r.kind, 'unknown');
});

test('pen: collars not loaded yet or failed: nothing is claimed', () => {
  const r = agg([an('1', 'c1')], null);
  assert.equal(r.kind, 'unavailable');
});

test('pen: no animals', () => {
  const r = agg([], [collar('c1', SYN)]);
  assert.equal(r.kind, 'none');
  assert.equal(r.total, 0);
});

test('pen: only server-only collars', () => {
  const cs = [collar('c1', sync({ state: 'NOT_PREPARED', serverOnly: true }))];
  const r = agg([an('1', 'c1')], cs);
  assert.equal(r.kind, 'server');
});
