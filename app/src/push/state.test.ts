import test from 'node:test';
import assert from 'node:assert/strict';
import { alertsPlacement, pushState, type PushFacts } from './state.ts';
import { decideOpen, parseAlertLink, parseOpenTarget } from './payload.ts';
import { tokenFailure } from './tokenFailure.ts';
import { pushRowText } from './texts.ts';

const base: PushFacts = { consent: true, permission: 'granted', channelOff: false, noGoogle: false, noFirebase: false, registration: 'ok', available: true, busy: false };
const s = (p: Partial<PushFacts>) => pushState({ ...base, ...p });

test('push state: on only when permission, channel, registration and available all hold', () => {
  assert.equal(s({}), 'on');
  assert.notEqual(s({ permission: 'undetermined' }), 'on');
  assert.notEqual(s({ registration: 'none' }), 'on');
  assert.notEqual(s({ available: null }), 'on');
});
test('push state: each of the other states', () => {
  assert.equal(s({ consent: false }), 'off');
  assert.equal(s({ consent: false, permission: 'denied' }), 'off', 'a refusal keeps consent false: it is their decision, no banner');
  assert.equal(s({ permission: 'denied' }), 'denied');
  assert.equal(s({ channelOff: true }), 'channelOff');
  assert.equal(s({ noGoogle: true }), 'noGoogle');
  assert.equal(s({ available: false }), 'unavailable');
  assert.equal(s({ noFirebase: true, registration: 'none' }), 'unavailable', 'a build without Firebase looks like the server not sending: no retry loop');
  assert.equal(s({ noFirebase: true, consent: false }), 'off');
  assert.equal(s({ registration: 'failed' }), 'failed');
  assert.equal(s({ registration: 'none', busy: true }), 'checking');
});
test('push state: a banner when it was on and stopped, a quiet line otherwise', () => {
  assert.equal(alertsPlacement('denied', true), 'banner');
  assert.equal(alertsPlacement('unavailable', true), 'banner');
  assert.equal(alertsPlacement('off', false), 'line');
  assert.equal(alertsPlacement('on', true), 'line');
  assert.equal(alertsPlacement('checking', true), 'none');
});
test('payload: only a breach with two plain ids opens anything', () => {
  assert.deepEqual(parseOpenTarget({ type: 'GEOFENCE_BREACH', alertId: 'a1', farmId: 'f1' }), { alertId: 'a1', farmId: 'f1' });
  assert.equal(parseOpenTarget({ type: 'OTHER', alertId: 'a1', farmId: 'f1' }), null);
  assert.equal(parseOpenTarget({ alertId: '../x', farmId: 'f1' }), null);
  assert.equal(parseOpenTarget({ alertId: 'a1' }), null);
  assert.equal(parseOpenTarget(null), null);
});
test('open decision: signed out, same farm, another farm with access, no access', () => {
  const t = { alertId: 'a', farmId: 'f2' };
  const m = [{ farmId: 'f1', farmName: 'Первая' }, { farmId: 'f2', farmName: 'Вторая' }];
  assert.deepEqual(decideOpen(t, { signedIn: false, farmId: null, memberships: [] }), { kind: 'login' });
  assert.deepEqual(decideOpen(t, { signedIn: true, farmId: 'f2', memberships: m }), { kind: 'open' });
  assert.deepEqual(decideOpen(t, { signedIn: true, farmId: 'f1', memberships: m }), { kind: 'ask', farmName: 'Вторая', currentName: 'Первая' });
  assert.deepEqual(decideOpen(t, { signedIn: true, farmId: 'f1', memberships: [m[0]] }), { kind: 'notFound' });
});
test('deep link: only qamqor://alert/<id>?farm=<id> with plain ids', () => {
  assert.deepEqual(parseAlertLink('qamqor://alert/al-1?farm=farm-smoke'), { alertId: 'al-1', farmId: 'farm-smoke' });
  assert.deepEqual(parseAlertLink('qamqor://alert/al-1?x=1&farm=f2'), { alertId: 'al-1', farmId: 'f2' });
  for (const bad of ['qamqor://alert/al-1', 'qamqor://alert/../x?farm=f', 'https://alert/al-1?farm=f', 'qamqor://settings?farm=f', 'qamqor://alert/a b?farm=f', null, 5]) assert.equal(parseAlertLink(bad), null, String(bad));
});
test('token failure: no Play services, no Firebase config, other', () => {
  assert.equal(tokenFailure('Google Play services are not available'), 'noGoogle');
  assert.equal(tokenFailure('Default FirebaseApp is not initialized in this process kz.qamqor.app'), 'noFirebase');
  assert.equal(tokenFailure('Fetching the token failed: boom'), 'error');
});
test('SERVICE_NOT_AVAILABLE (a transient FCM failure) is an error with a retry, not "no Google"', () => {
  assert.equal(tokenFailure('SERVICE_NOT_AVAILABLE'), 'error');
  assert.equal(tokenFailure('java.io.IOException: SERVICE_NOT_AVAILABLE'), 'error');
  assert.equal(tokenFailure('GOOGLE_PLAY_SERVICES_MISSING'), 'noGoogle');
  const facts = { consent: true, permission: 'granted' as const, channelOff: false, noGoogle: false, noFirebase: false, registration: 'failed' as const, available: null, busy: false };
  assert.equal(pushState(facts), 'failed');
  assert.equal(pushRowText('failed', ((k: string) => k) as never, 'f').action, 'retry');
});
