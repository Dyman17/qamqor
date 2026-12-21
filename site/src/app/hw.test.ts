import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { computeHeadline } from './headline.ts';

// hw.ts imports the DOM-bound i18n and api modules (parameter properties, not strip-only TS): stub those two, so only hw.ts itself is tested.
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  if (/(^|\\/)i18n$/.test(spec) && ctx.parentURL?.endsWith('/hw.ts')) return { url: 'data:text/javascript,export const t = (k) => k;', shortCircuit: true };
  if (spec === './api' || spec === './common') return { url: 'data:text/javascript,export class ApiError extends Error {} export const errText = String; export const absTime = String; export const fmtAt = (i) => "T:" + i;', shortCircuit: true };
  if (spec === './clock') return next('./clock.ts', ctx);
  return next(spec, ctx);
}`));
const { alertBody, headlineText, linkOf, syncView, commandWord, commandDone, commandRejectReason, configRejectReason, alertTitle, alertVisual, alertEvent, protWeakText } = await import('./hw.ts');

const NOW = Date.parse('2026-12-14T12:00:00Z');
const old = new Date(NOW - 30 * 60000).toISOString();

test('headlineText: the "out of zone" fragment comes BEFORE the "positions unknown" sentence', () => {
  const h = computeHeadline([{ status: 'danger', collarId: 'c', penId: 'p', lastSeenAt: old }], null, [], NOW);
  assert.equal(h.kind, 'unknown');
  const text = headlineText(h, ['OUT-OF-ZONE: 1'], (iso) => iso);
  assert.ok(text.startsWith('OUT-OF-ZONE: 1.'), text);
  assert.ok(text.length > 'OUT-OF-ZONE: 1.'.length, 'the unknown sentence still follows');
  assert.ok(!headlineText(h, [], (iso) => iso).includes('OUT-OF-ZONE'));
});

test('linkOf: the explicit transport wins over what a base has heard', () => {
  const gw: any = { status: 'ACTIVE', name: 'B', collarsHeard: [{ deviceId: 'QAM-1', lastHeardAt: '2026-12-14T11:59:00Z', rssi: -90, snr: 5 }] };
  assert.equal(linkOf('QAM-1', 'WIFI', [gw]).transport, 'WIFI');
  assert.equal(linkOf('QAM-1', 'CELL', null).transport, 'CELL');
  assert.equal(linkOf('QAM-1', null, [gw]).transport, 'LORA'); // old server: guess from the base
  assert.equal(linkOf('QAM-2', null, [gw]).transport, null);
});

test('syncView: a removed fence is "removal pending" until the collar confirms, then "removal done"; old servers are unchanged', () => {
  const base = { appliedAt: null, appliedVersion: null };
  assert.deepEqual(syncView({ ...base, state: 'NO_FENCE', removal: 'PENDING' }, true, NOW), { tone: 'warn', key: 'removalPending' });
  assert.deepEqual(syncView({ ...base, state: 'NO_FENCE', removal: 'PENDING' }, false, NOW), { tone: 'warn', key: 'removalPending' }); // offline: still not confirmed
  assert.deepEqual(syncView({ ...base, state: 'NO_FENCE', removal: 'CONFIRMED' }, true, NOW), { tone: 'ok', key: 'removalDone' });
  assert.deepEqual(syncView({ ...base, state: 'NO_FENCE', removal: null }, true, NOW), { tone: 'none', key: 'noFence' });
  assert.deepEqual(syncView({ ...base, state: 'NO_FENCE' }, true, NOW), { tone: 'none', key: 'noFence' });
  assert.deepEqual(syncView({ ...base, state: 'SYNCED' }, true, NOW), { tone: 'ok', key: 'synced' });
});

test('syncView: a refused fence is "rejected" with its reason (online or not); a refused removal is "removalRejected"; SYNCED and old servers are unchanged', () => {
  const base = { appliedAt: null, appliedVersion: null };
  const rejection = { version: 3, reason: 'GEOMETRY' as const, at: old };
  assert.deepEqual(syncView({ ...base, state: 'PENDING', rejection }, true, NOW), { tone: 'warn', key: 'rejected', reason: 'GEOMETRY' });
  assert.deepEqual(syncView({ ...base, state: 'PENDING', rejection }, false, NOW), { tone: 'warn', key: 'rejected', reason: 'GEOMETRY' });
  assert.deepEqual(syncView({ ...base, state: 'NO_FENCE', removal: 'PENDING', rejection: { ...rejection, reason: 'VERSION' } }, true, NOW), { tone: 'warn', key: 'removalRejected', reason: 'VERSION' });
  assert.deepEqual(syncView({ ...base, state: 'SYNCED', rejection }, true, NOW), { tone: 'ok', key: 'synced' });
  assert.deepEqual(syncView({ ...base, state: 'PENDING', rejection: null }, true, NOW), { tone: 'warn', key: 'neverApplied' });
  assert.deepEqual(syncView({ ...base, state: 'PENDING' }, true, NOW), { tone: 'warn', key: 'neverApplied' });
});

test('commands: REJECTED is a terminal state with its own word, never "executed"; unknown states stay unknown', () => {
  assert.equal(commandWord('REJECTED'), 'a.cmd.REJECTED');
  assert.equal(commandWord('EXECUTED'), 'a.cmd.EXECUTED');
  assert.equal(commandWord('SOMETHING_NEW'), 'a.cmd.unknown');
  assert.equal(commandDone('REJECTED'), true);
  assert.equal(commandDone('SENT'), false);
  assert.equal(commandRejectReason('INVALID_ARGUMENT'), 'a.cmd.reason.INVALID_ARGUMENT');
  assert.equal(commandRejectReason('FUTURE'), '');
  assert.equal(commandRejectReason(undefined), '');
  assert.equal(configRejectReason('CRC'), 'a.co.rej.CRC');
  assert.equal(configRejectReason('FUTURE'), '');
});

test('syncView: a removed fence on a collar that is not LoRa and never confirmed a config is "no fence", not "removal pending"', () => {
  const s = { state: 'NO_FENCE', appliedAt: null, appliedVersion: null, removal: 'PENDING' as const };
  assert.deepEqual(syncView(s, true, NOW, null), { tone: 'none', key: 'noFence' });
  assert.deepEqual(syncView(s, true, NOW, 'WIFI'), { tone: 'none', key: 'noFence' });
  assert.deepEqual(syncView(s, true, NOW, 'LORA'), { tone: 'warn', key: 'removalPending' });
  assert.deepEqual(syncView({ ...s, appliedVersion: 2 }, true, NOW, 'WIFI'), { tone: 'warn', key: 'removalPending' });
});

test('syncView: a collar that never used a base is "server checks", not a PENDING that never ends; an older server (no field) is unchanged', () => {
  const base = { appliedAt: null, appliedVersion: null };
  assert.deepEqual(syncView({ ...base, state: 'NOT_PREPARED', serverOnly: true }, true, NOW), { tone: 'none', key: 'serverOnly' });
  assert.deepEqual(syncView({ ...base, state: 'NOT_PREPARED', serverOnly: true }, false, NOW), { tone: 'none', key: 'serverOnly' });
  assert.deepEqual(syncView({ ...base, state: 'NOT_PREPARED', serverOnly: false }, true, NOW), { tone: 'none', key: 'notPrepared' });
  assert.deepEqual(syncView({ ...base, state: 'NOT_PREPARED' }, true, NOW), { tone: 'none', key: 'notPrepared' });
  assert.deepEqual(syncView({ ...base, state: 'PENDING', serverOnly: false }, true, NOW), { tone: 'warn', key: 'neverApplied' });
});

test('alertBody: breach, return and GPS-lost are built from the structured data (i18n); everything else keeps the server message', () => {
  const a = { type: 'GEOFENCE_BREACH', severity: 'CRITICAL', animalName: 'Мира', lat: 43.65123456, lng: 51.1579, message: 'SERVER' } as const;
  assert.equal(alertBody(a), 'a.al.body.GEOFENCE_BREACH'); // the stub t() returns the key: the i18n key is used
  assert.equal(alertBody({ ...a, type: 'GEOFENCE_RETURN', severity: 'INFO', lat: null, lng: null }), 'a.al.body.GEOFENCE_RETURN');
  assert.equal(alertBody({ ...a, type: 'GPS_LOST', severity: 'WARNING', lat: null, lng: null }), 'a.al.body.GPS_LOST');
  // not enough data for a correct text: the server message
  assert.equal(alertBody({ ...a, lat: null }), 'SERVER');
  assert.equal(alertBody({ ...a, lat: Number.NaN }), 'SERVER');
  assert.equal(alertBody({ ...a, animalName: null }), 'SERVER');
  assert.equal(alertBody({ ...a, severity: 'WARNING' }), 'SERVER'); // the already-finished breach from the base's queue has another text
  for (const type of ['DEVICE_OFFLINE', 'DEVICE_RESTORED', 'SIGNAL_LIMIT_REACHED', 'GATEWAY_OFFLINE', 'COLLAR_AUTONOMOUS', 'CONFIG_STALE', 'BATTERY_LOW', 'SOMETHING_NEW']) {
    assert.equal(alertBody({ ...a, type }), 'SERVER', type);
  }
});

test('syncView: NOT_BUILDABLE is the server\'s verdict (also for an offline collar); CONFIG_CHANGED / EXPIRED need a live collar', () => {
  const p = { state: 'PENDING', appliedAt: null, appliedVersion: 3 } as const;
  assert.deepEqual(syncView({ ...p, pendingReason: 'NOT_BUILDABLE' }, false, NOW), { tone: 'warn', key: 'notBuildable' });
  assert.deepEqual(syncView({ ...p, pendingReason: 'NOT_BUILDABLE' }, true, NOW), { tone: 'warn', key: 'notBuildable' });
  assert.deepEqual(syncView({ ...p, pendingReason: 'CONFIG_CHANGED' }, true, NOW), { tone: 'warn', key: 'configChanged' });
  assert.deepEqual(syncView({ ...p, pendingReason: 'EXPIRED' }, true, NOW), { tone: 'warn', key: 'expired' });
  assert.deepEqual(syncView({ ...p, pendingReason: 'EXPIRED' }, false, NOW), { tone: 'off', key: 'unknown' });
});

test('commands: CANCELLED is a known, finished state', () => {
  assert.equal(commandDone('CANCELLED'), true);
  assert.equal(commandWord('CANCELLED'), 'a.cmd.CANCELLED');
});

test('alertBody: a base alert is built from the base name (and its last signal time)', () => {
  const g = { type: 'GATEWAY_OFFLINE', severity: 'CRITICAL', animalName: null, lat: null, lng: null, message: 'SERVER', gatewayName: 'Ферма-1', gatewayLastSeenAt: '2026-12-14T12:00:00Z' } as const;
  assert.equal(alertBody(g), 'a.al.body.GATEWAY_OFFLINE');
  assert.equal(alertBody({ ...g, gatewayLastSeenAt: null }), 'a.al.body.GATEWAY_OFFLINE_NT');
  assert.equal(alertBody({ ...g, type: 'GATEWAY_RESTORED' }), 'a.al.body.GATEWAY_RESTORED');
  assert.equal(alertBody({ ...g, gatewayName: null }), 'SERVER');
});

test('PROTECTION_WEAK: a known type with its own title, event phrase, icon and the warning tone; the body is built from the animal name', () => {
  assert.equal(alertTitle('PROTECTION_WEAK'), 'a.al.t.PROTECTION_WEAK');
  assert.equal(alertEvent('PROTECTION_WEAK'), 'a.ov.ev.PROTECTION_WEAK');
  assert.deepEqual(alertVisual('PROTECTION_WEAK'), { icon: 'shield-warning', tone: 'warning' });
  const a = { type: 'PROTECTION_WEAK', severity: 'WARNING', animalName: 'Мира', lat: null, lng: null, message: 'SERVER' } as const;
  assert.equal(alertBody(a), 'a.al.body.PROTECTION_WEAK');
  assert.equal(alertBody({ ...a, animalName: null }), 'SERVER', 'without the animal name the server message stays');
});

test('protWeakText: only true with a start time says anything; false, null and absent say nothing', () => {
  assert.equal(protWeakText({ protectionWeak: true, protectionWeakSince: '2026-12-21T10:00:00Z' }, 'Asia/Aqtau'), 'a.co.protWeak');
  assert.equal(protWeakText({ protectionWeak: true, protectionWeakSince: null }, 'Asia/Aqtau'), null);
  assert.equal(protWeakText({ protectionWeak: false, protectionWeakSince: null }, 'Asia/Aqtau'), null);
  assert.equal(protWeakText({ protectionWeak: null }, 'Asia/Aqtau'), null);
  assert.equal(protWeakText({}, 'Asia/Aqtau'), null);
});
