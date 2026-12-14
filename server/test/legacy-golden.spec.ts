import { TelemetryService } from '../src/telemetry/telemetry.service';
import { GeofenceService } from '../src/geofences/geofence.service';

/**
 * Golden test: an OLD JSON ping (no hardware-v1 field, no Authorization) must get exactly the response it got
 * before hardware-v1: the same keys with the same values (and no `cfg`, `configVersion: 1`). The expected objects
 * below were taken from the service as it was before the hardware-v1 change (commit 388405c): this file also passes
 * unchanged against that commit.
 */
const poly = {
  type: 'Polygon',
  coordinates: [[[51.15, 43.645], [51.165, 43.645], [51.165, 43.655], [51.15, 43.655], [51.15, 43.645]]],
};

function setup() {
  const prisma: any = {
    animal: { update: jest.fn() },
    device: { update: jest.fn(), create: jest.fn() },
    telemetry: { create: jest.fn(), findFirst: jest.fn(async () => null) },
    deviceCommand: { findFirst: jest.fn(async () => null), updateMany: jest.fn(async () => ({ count: 1 })) },
  };
  const alerts: any = { triggerGeofenceBreach: jest.fn(), resolveGeofenceBreach: jest.fn(), triggerGpsLost: jest.fn(), resolveGpsLost: jest.fn(), restoreDevice: jest.fn() };
  const signals: any = { applyLimits: jest.fn(async (a: any) => ({ sound: a.sound, vibrate: a.vibrate, suppressed: false })) };
  const config: any = { get: (_k: string, d: string) => d };
  const svc = new TelemetryService(prisma, new GeofenceService({} as any), alerts, config, signals);
  const device: any = {
    id: 'd1', deviceId: 'QAM-0001', code: '00000001', farmId: 'f1', status: 'ONLINE', lastHeartbeatAt: new Date(),
    farm: { timezone: 'Asia/Aqtau', dataMode: 'REAL' },
    animal: { id: 'a1', name: 'A', species: 'CATTLE', isOutsideGeofence: false, activeGeofence: { polygonJson: poly } },
  };
  return { svc, prisma, device };
}
// The OPTIONAL Wi-Fi keys added later (capability flag, position-accepted flag, cue slack and escape speed) are stripped here: an old collar ignores unknown
// keys, and their own contract is asserted in wifi-signal-policy.spec.ts. Everything else must stay byte-for-byte as before.
const wire = (o: any) => {
  const { wifiPolicyVersion: _a, positionAccepted: _b, cueSlackM: _c, cueEscapeKmh: _d, ...rest } = o;
  return JSON.parse(JSON.stringify({ ...rest, serverTime: typeof o.serverTime }));
};
const ping = (lat: number, extra: any = {}): any => ({ deviceId: 'QAM-0001', timestamp: new Date().toISOString(), latitude: lat, longitude: 51.157, accuracy: 5, signal: -70, satellites: 9, ...extra });

describe('old JSON ping: response is unchanged by hardware-v1', () => {
  it('GREEN', async () => {
    const { svc, device } = setup();
    expect(wire(await svc.processDeviceTelemetry(device, ping(43.65)))).toEqual({
      success: true, mode: 'REAL', serverTime: 'string', nextInterval: 300, configVersion: 1, inFence: true, zone: 'GREEN',
      distanceToBorderMeters: 556, toneFrequencyHz: 0, sound: false, vibrate: false, vibrateDurationMs: 0, suppressedBy: null,
      warningMessage: 'Zone GREEN: safe grazing. No signals.', controlMode: 'AUTO',
    });
  });

  // 2026-12-14: the ONLY changed value of the golden replies is nextInterval in YELLOW/ORANGE/RED (was 300 / 60, now WIFI_ZONE_PING_INTERVAL_SEC = 5);
  // every field, its name and its meaning are as before, and an old firmware obeys any nextInterval.
  it('RED (sound and vibration), near-border cadence', async () => {
    const { svc, device } = setup();
    expect(wire(await svc.processDeviceTelemetry(device, ping(43.6552)))).toEqual({
      success: true, mode: 'REAL', serverTime: 'string', nextInterval: 5, configVersion: 1, inFence: false, zone: 'RED',
      distanceToBorderMeters: 22.2, toneFrequencyHz: 2400, sound: true, vibrate: true, vibrateDurationMs: 3000, suppressedBy: null,
      warningMessage: 'Zone RED: outside the border (22.2 m). Sound (2400 Hz) and vibration.', controlMode: 'AUTO',
    });
  });

  it('no fix (UNKNOWN) and an unclaimed device', async () => {
    const { svc, device } = setup();
    expect(wire(await svc.processDeviceTelemetry(device, { deviceId: 'QAM-0001' } as any))).toEqual({
      success: true, mode: 'REAL', serverTime: 'string', nextInterval: 300, configVersion: 1, inFence: null, zone: 'UNKNOWN',
      distanceToBorderMeters: null, toneFrequencyHz: 0, sound: false, vibrate: false, vibrateDurationMs: 0, suppressedBy: null,
      warningMessage: 'Zone UNKNOWN: no GPS fix. No signals.', controlMode: 'AUTO',
    });
    const free = setup();
    free.device.farmId = null; free.device.farm = null; free.device.animal = null;
    expect(wire(await free.svc.processDeviceTelemetry(free.device, ping(43.65)))).toEqual({
      success: true, mode: 'REAL', serverTime: 'string', nextInterval: 30, configVersion: 1, inFence: null, zone: 'UNKNOWN',
      distanceToBorderMeters: null, toneFrequencyHz: 0, sound: false, vibrate: false, vibrateDurationMs: 0, suppressedBy: null,
      warningMessage: 'Device not claimed yet', controlMode: 'AUTO',
    });
  });

  it('the stored row of an old ping has no hardware-v1 column (only the 8b origin fields, migration 0023)', async () => {
    const { svc, prisma, device } = setup();
    device.lastHeartbeatAt = new Date(Date.now() - 60_000); // past the 10 s device-write throttle
    await svc.processDeviceTelemetry(device, ping(43.65));
    const data = prisma.telemetry.create.mock.calls[0][0].data;
    expect(Object.keys(data).sort()).toEqual(['accuracy', 'animalId', 'backfill', 'deviceId', 'heartRate', 'isOutsideGeofence', 'latitude', 'longitude', 'pointSource', 'satellites', 'segmentId', 'signal', 'timeReliable', 'timestamp']);
    expect(Object.keys(prisma.device.update.mock.calls[0][0].data).sort()).toEqual(['lastHeartbeatAt', 'signal', 'status']);
  });
});
