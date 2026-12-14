import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DeviceTelemetryDto } from '../src/telemetry/dto/device-telemetry.dto';
import { deviceOfflineThresholdSec, loraConfirmedCadenceSec, transportIntervals } from '../src/devices/intervals';
import { deviceThresholdMs } from '../src/devices/connectivity';
import { geofenceSyncOf, linkFieldsOf, toCollarDto } from '../src/devices/devices.service';
import { gatewayOnlyViolation } from '../src/devices/device-auth.guard';

/** lora-safety round 2, pure parts: the cadence of a LoRa collar (item 4) and the sync state of a collar that never used a base (item 6). */
describe('cadence of a LoRa collar (item 4)', () => {
  const env = (o: Record<string, string> = {}) => (k: string) => o[k];
  it('confirmed cadence = pollSecOverride, else the ordinary LoRa cadence (300 s)', () => {
    const ti = transportIntervals(env());
    expect(loraConfirmedCadenceSec({ pollSecOverride: 3600 }, ti)).toBe(3600);
    expect(loraConfirmedCadenceSec({ pollSecOverride: null }, ti)).toBe(300);
    expect(loraConfirmedCadenceSec({ pollSecOverride: 0 }, ti)).toBe(300);
    expect(loraConfirmedCadenceSec({}, ti)).toBe(300);
    expect(loraConfirmedCadenceSec({}, transportIntervals(env({ LORA_NORMAL_PING_INTERVAL_SEC: '600' })))).toBe(600);
  });
  it('a collar told 3600 s over the HTTP nextInterval only (no SET_POLL_SECONDS) is offline after 900 s, not 10800 s', () => {
    expect(deviceOfflineThresholdSec({ lastTransport: 'LORA', lastIssuedIntervalSec: 3600 }, env())).toBe(900);
  });
  it('a collar that really got SET_POLL_SECONDS 3600 is offline after 3 x 3600 s; 60 s never goes below the global 900 s', () => {
    expect(deviceOfflineThresholdSec({ lastTransport: 'LORA', pollSecOverride: 3600, lastIssuedIntervalSec: 60 }, env())).toBe(10800);
    expect(deviceOfflineThresholdSec({ lastTransport: 'LORA', pollSecOverride: 60, lastIssuedIntervalSec: 60 }, env())).toBe(900);
  });
  it('Wi-Fi and a collar without a transport: unchanged (3 x the last issued interval, never below 900 s)', () => {
    expect(deviceOfflineThresholdSec({ lastTransport: 'WIFI', lastIssuedIntervalSec: 1800 }, env())).toBe(5400);
    expect(deviceOfflineThresholdSec({ lastIssuedIntervalSec: 30 }, env())).toBe(900);
    expect(deviceOfflineThresholdSec({ lastTransport: 'WIFI', pollSecOverride: 3600 }, env())).toBe(900);
    expect(deviceThresholdMs({ lastTransport: 'LORA', pollSecOverride: 1800 })).toBe(5_400_000);
  });
  it('expectedIntervalSec of a LoRa collar is the confirmed cadence; Wi-Fi keeps the last issued interval', () => {
    expect(linkFieldsOf({ lastTransport: 'LORA', lastIssuedIntervalSec: 60, pollSecOverride: 1800 })).toMatchObject({ transport: 'LORA', expectedIntervalSec: 1800 });
    expect(linkFieldsOf({ lastTransport: 'LORA', lastIssuedIntervalSec: 3600 })).toMatchObject({ expectedIntervalSec: 300 });
    expect(linkFieldsOf({ lastTransport: 'WIFI', lastIssuedIntervalSec: 45 })).toMatchObject({ expectedIntervalSec: 45 });
    expect(linkFieldsOf({ lastTransport: null, lastIssuedIntervalSec: 0 })).toMatchObject({ expectedIntervalSec: null });
  });
  it('timeValid is a gateway-only field', () => {
    expect(gatewayOnlyViolation({ timeValid: false })).toMatch(/timeValid/);
    expect(gatewayOnlyViolation({ latitude: 1 })).toBeNull();
  });
  it('a fix needs a time, unless the base says the collar clock was not valid', async () => {
    const errs = (o: object) => validate(plainToInstance(DeviceTelemetryDto, { code: '12345678', latitude: 43.65, longitude: 51.157, accuracy: 5, ...o }));
    expect(await errs({ timeValid: false, backfill: true })).toHaveLength(0);
    expect((await errs({ timeValid: true })).map((e) => e.property)).toContain('timestamp');
    expect((await errs({})).map((e) => e.property)).toContain('timestamp');
  });
});

describe('geofenceSync of a collar that never came through a base (item 6)', () => {
  const fenced = { id: 'a', activeGeofenceId: 'g' };
  it('Wi-Fi collar with a fence, a config issued by the base heartbeat, never acked: not PENDING, flagged as server-checked', () => {
    const s = geofenceSyncOf({ cfgVersion: 1n, cfgBlobHash: 'h', cfgAckVersion: null, lastTransport: null, animal: fenced });
    expect(s.state).toBe('NOT_PREPARED');
    expect(s.serverOnly).toBe(true);
    expect(s).toMatchObject({ configVersion: 1, appliedVersion: null });
    expect(geofenceSyncOf({ cfgVersion: 1n, cfgBlobHash: 'h', lastTransport: 'WIFI', animal: fenced })).toMatchObject({ state: 'NOT_PREPARED', serverOnly: true });
  });
  it('once a base has heard it, or it has acked a config, it is a normal PENDING / SYNCED collar', () => {
    expect(geofenceSyncOf({ cfgVersion: 1n, cfgBlobHash: 'h', lastTransport: 'LORA', animal: fenced })).toMatchObject({ state: 'PENDING', serverOnly: false });
    expect(geofenceSyncOf({ cfgVersion: 2n, cfgBlobHash: 'h', cfgAckVersion: 1n, lastTransport: null, animal: fenced })).toMatchObject({ state: 'PENDING', serverOnly: false });
    expect(geofenceSyncOf({ cfgVersion: 2n, cfgBlobHash: 'h', cfgAckVersion: 2n, lastTransport: null, animal: fenced }, null, { hasFence: true, blobHash: 'h' })).toMatchObject({ state: 'SYNCED', serverOnly: false });
  });
  it('no fence and no config keep their states; the field is always present', () => {
    expect(geofenceSyncOf({ cfgVersion: null, animal: fenced })).toMatchObject({ state: 'NOT_PREPARED', serverOnly: false });
    expect(geofenceSyncOf({ cfgVersion: 1n, animal: { id: 'a', activeGeofenceId: null } })).toMatchObject({ state: 'NO_FENCE', serverOnly: false });
  });
  it('the Collar DTO carries it', () => {
    const d = toCollarDto({ deviceId: 'QAM-1', animal: { id: 'a', name: 'x', activeGeofenceId: 'g' }, cfgVersion: 1n, cfgBlobHash: 'h' });
    expect(d.geofenceSync).toMatchObject({ state: 'NOT_PREPARED', serverOnly: true });
  });
});
