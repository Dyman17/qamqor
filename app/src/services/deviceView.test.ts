import test from 'node:test';
import assert from 'node:assert/strict';
import { collarKey, gatewayKey, parseDeviceKey, deviceGone, voltageMv, batteryReading, cleanCode } from './deviceView.ts';

test('keys keep a collar and a base apart', () => {
  assert.deepEqual(parseDeviceKey(collarKey('QAM-00001234')), { kind: 'collar', id: 'QAM-00001234' });
  assert.deepEqual(parseDeviceKey(gatewayKey('g1')), { kind: 'gateway', id: 'g1' });
  assert.equal(parseDeviceKey('x:1'), null);
  assert.equal(parseDeviceKey('c:'), null);
  assert.equal(parseDeviceKey(null), null);
});
test('gone only after a successful read of the list the device would be in', () => {
  assert.equal(deviceGone(collarKey('a'), null, []), false);
  assert.equal(deviceGone(collarKey('a'), [], null), true);
  assert.equal(deviceGone(collarKey('a'), [{ deviceId: 'a' }], null), false);
  assert.equal(deviceGone(gatewayKey('g'), [], null), false);
  assert.equal(deviceGone(gatewayKey('g'), null, [{ id: 'h' }]), true);
});
test('voltage is a real number of millivolts or nothing', () => {
  assert.equal(voltageMv(3712.4), 3712);
  for (const bad of [undefined, null, 0, -5, Number.NaN, '3700', Infinity]) assert.equal(voltageMv(bad), null);
});
test('a typed code keeps its leading zero and its length', () => {
  assert.equal(cleanCode('0012 3456'), '00123456');
  assert.equal(cleanCode('0123456'), '0123456'); // 7 digits stay 7: the form does not pad
  assert.equal(cleanCode('123456789'), '12345678');
  assert.equal(cleanCode('a1b2'), '12');
});

test('batteryReading: volts with the time of the sample, never a percentage, hidden without a time', () => {
  assert.deepEqual(batteryReading({ mv: 3840, measuredAt: '2026-12-12T09:10:00.000Z', source: 'LORA', percent: null }), { volts: 3.84, measuredAt: '2026-12-12T09:10:00.000Z' });
  for (const bad of [null, undefined, 5, {}, { mv: 3840 }, { mv: 3840, measuredAt: 'not a date' }, { mv: 0, measuredAt: '2026-12-12T09:10:00Z' }, { mv: '3840', measuredAt: '2026-12-12T09:10:00Z' }]) assert.equal(batteryReading(bad), null);
});
