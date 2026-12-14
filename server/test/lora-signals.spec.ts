import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { AlertsService } from '../src/alerts/alerts.service';
import { CollarConfigService } from '../src/collar-config/collar-config.service';
import { GeofenceService } from '../src/geofences/geofence.service';
import { SignalsService } from '../src/signals/signals.service';
import { LiveViewersService } from '../src/telemetry/live-viewers.service';
import { TelemetryService } from '../src/telemetry/telemetry.service';
import { FakePrisma } from './helpers/fake-prisma';

/**
 * For a collar behind a base (LoRa) the COLLAR decides about sound and vibration (zoneAuthority COLLAR, or shadow mode with
 * no signals at all). What it really delivered comes back as `events` and is recorded from there, once. The server's own
 * zone prediction is never recorded, never counted against the daily limit, never raises SIGNAL_LIMIT_REACHED and is never
 * an instruction to actuate. A Wi-Fi collar is driven by the server's answer and keeps the old behaviour.
 */
const SQUARE = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.165, 43.645], [51.165, 43.655], [51.15, 43.655], [51.15, 43.645]]] };
const INSIDE = { latitude: 43.65, longitude: 51.157 };
const YELLOW = { latitude: 43.6546, longitude: 51.157 };
const RED = { latitude: 43.6552, longitude: 51.157 };
const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();

describe('signals of a LoRa collar', () => {
  const prisma = new FakePrisma();
  const env: Record<string, string> = { TELEMETRY_STORE_MIN_SEC: '0' };
  const config = { get: (k: string, d?: any) => env[k] ?? d } as unknown as ConfigService;
  let svc: TelemetryService;
  let signals: SignalsService;
  let farm: any, animal: any;
  let seq = 0;

  const load = () => prisma.device.findUnique({ where: { code: '11111111' }, include: { farm: true, animal: { include: { activeGeofence: true } } } }) as Promise<any>;
  const lora = async (dto: Record<string, any>) => {
    const device = await load();
    return svc.processDeviceTelemetry(
      device,
      { code: '11111111', transport: 'LORA', accuracy: 5, rssi: -95, ...INSIDE, bootId: 1, seq: ++seq, timestamp: iso(), ...dto, deviceId: device.deviceId } as any,
      { gateway: { id: 'gw1', farmId: farm.id, name: 'base', minIntervalSec: 60 } },
    );
  };
  const wifi = async (dto: Record<string, any>) => {
    const device = await load();
    return svc.processDeviceTelemetry(device, { code: '11111111', accuracy: 5, ...INSIDE, timestamp: iso(), ...dto, deviceId: device.deviceId } as any);
  };
  const alertsOf = (type: string) => prisma.tables.alert.filter((a) => a.type === type);

  beforeEach(async () => {
    for (const t of Object.keys(prisma.tables)) prisma.tables[t] = [];
    seq = 0;
    farm = await prisma.farm.create({ data: { name: 'A', ownerId: 'u1' } });
    const fence = await prisma.geofence.create({ data: { farmId: farm.id, name: 'pen', polygonJson: SQUARE } });
    animal = await prisma.animal.create({ data: { farmId: farm.id, name: 'Mira', tagNumber: 'A-1', species: 'CATTLE', activeGeofenceId: fence.id } });
    await prisma.device.create({ data: { deviceId: 'QAM-11111111', code: '11111111', secretHash: 'x', farmId: farm.id, animalId: animal.id, status: 'ONLINE', lastHeartbeatAt: new Date(Date.now() - 60_000) } });
    const alerts = new AlertsService(prisma as any);
    signals = new SignalsService(prisma as any, alerts);
    svc = new TelemetryService(prisma as any, new GeofenceService(prisma as any), alerts, config, signals, new LiveViewersService(), new CollarConfigService(prisma as any, config));
  });

  for (const [name, flags] of [['shadow mode', { autonomousSignals: false }], ['autonomous signals on', { autonomousSignals: true }]] as const) {
    it(`${name}: the server's own prediction is not an instruction and is neither recorded nor counted`, async () => {
      await prisma.device.update({ where: { code: '11111111' }, data: flags });
      const spy = jest.spyOn(signals, 'applyLimits');
      const r = await lora({ ...RED });
      expect(r).toMatchObject({ zone: 'RED', sound: false, vibrate: false, vibrateDurationMs: 0, toneFrequencyHz: 0, suppressedBy: null });
      expect(r.warningMessage).not.toMatch(/Sound|vibration/i);
      expect(spy).not.toHaveBeenCalled();
      expect(prisma.tables.signalEvent).toHaveLength(0);
      expect(alertsOf('GEOFENCE_BREACH')).toHaveLength(1); // the zone logic and its alerts are untouched
    });
  }

  it('repeated predicted signals cannot use up the daily limit or raise SIGNAL_LIMIT_REACHED', async () => {
    await prisma.signalLimit.create({ data: { farmId: farm.id, level: 'SOUND', dailyLimit: 1, unlimited: false } });
    for (let i = 0; i < 4; i++) await lora({ ...(i % 2 ? YELLOW : RED), timestamp: iso(i * 1000) });
    expect(prisma.tables.signalEvent).toHaveLength(0);
    expect(alertsOf('SIGNAL_LIMIT_REACHED')).toHaveLength(0);
    expect(await prisma.signalEvent.count({ where: { animalId: animal.id, level: 'SOUND' } })).toBe(0);
  });

  it('what the collar reports is counted exactly once, also when the packet is retried or processed again', async () => {
    const events = [{ type: 'SIGNAL', level: 'SOUND', ageSec: 20 }, { type: 'SIGNAL', level: 'VIBRATION', ageSec: 19 }];
    const p = { ...RED, seq: 9, bootId: 3, events };
    await lora({ ...p, timestamp: iso(-500) });
    await lora({ ...p, timestamp: iso(-400) }); // the base retransmits
    expect(prisma.tables.signalEvent.map((e) => e.level).sort()).toEqual(['SOUND', 'VIBRATION']);
    expect(await prisma.signalEvent.count({ where: { animalId: animal.id, level: 'SOUND' } })).toBe(1);
    // a taken-over claim re-runs the same packet with the same instants: recordDelivered itself is idempotent
    const at = new Date(Date.now() - 20_000);
    const args = { farmId: farm.id, timezone: 'Asia/Aqtau', animal: { id: animal.id, name: 'Mira' }, deviceId: 'QAM-11111111', events: [{ level: 'SOUND' as const, at }] };
    await signals.recordDelivered(args);
    await signals.recordDelivered(args);
    expect(prisma.tables.signalEvent.filter((e) => e.level === 'SOUND' && e.at.getTime() === at.getTime())).toHaveLength(1);
  });

  it('a Wi-Fi collar keeps the old behaviour: the server decides, records and counts', async () => {
    const r = await wifi({ ...RED });
    expect(r).toMatchObject({ zone: 'RED', sound: true, vibrate: true, vibrateDurationMs: 3000 });
    expect(r.toneFrequencyHz).toBeGreaterThan(0);
    expect(prisma.tables.signalEvent.map((e) => e.level).sort()).toEqual(['SOUND', 'VIBRATION']);
  });
});
