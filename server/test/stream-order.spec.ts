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
 * The live SSE stream carries the CURRENT state only: a stale, retried (duplicate) or queued (historical) packet is stored and
 * answered, but never broadcast, because clients apply an event unconditionally (its coordinates and lastSeenAt) and would
 * move the live marker backwards.
 */
const SQUARE = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.165, 43.645], [51.165, 43.655], [51.15, 43.655], [51.15, 43.645]]] };
const INSIDE = { latitude: 43.65, longitude: 51.157 };
const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();

describe('live stream never goes backwards', () => {
  const prisma = new FakePrisma();
  const env: Record<string, string> = { TELEMETRY_STORE_MIN_SEC: '0' };
  const config = { get: (k: string, d?: any) => env[k] ?? d } as unknown as ConfigService;
  let svc: TelemetryService;
  let farm: any, animal: any, gateway: any;
  let events: any[];
  let seq = 0;

  const loadDevice = () => prisma.device.findUnique({ where: { code: '11111111' }, include: { farm: true, animal: { include: { activeGeofence: true } } } }) as Promise<any>;
  const lora = async (dto: Record<string, any>) => {
    const device = await loadDevice();
    return svc.processDeviceTelemetry(
      device,
      { code: '11111111', transport: 'LORA', accuracy: 5, rssi: -95, ...INSIDE, bootId: 1, seq: ++seq, timestamp: iso(), ...dto, deviceId: device.deviceId } as any,
      { gateway: { id: gateway.id, farmId: farm.id, name: 'base', minIntervalSec: 60 } },
    );
  };
  const wifi = async (dto: Record<string, any>) => {
    const device = await loadDevice();
    return svc.processDeviceTelemetry(device, { code: '11111111', accuracy: 5, ...INSIDE, timestamp: iso(), ...dto, deviceId: device.deviceId } as any);
  };

  beforeEach(async () => {
    for (const t of Object.keys(prisma.tables)) prisma.tables[t] = [];
    seq = 0;
    farm = await prisma.farm.create({ data: { name: 'A', ownerId: 'u1' } });
    const fence = await prisma.geofence.create({ data: { farmId: farm.id, name: 'pen', polygonJson: SQUARE } });
    animal = await prisma.animal.create({ data: { farmId: farm.id, name: 'Mira', tagNumber: 'A-1', species: 'CATTLE', activeGeofenceId: fence.id } });
    await prisma.device.create({ data: { deviceId: 'QAM-11111111', code: '11111111', secretHash: 'x', farmId: farm.id, animalId: animal.id, status: 'ONLINE', lastHeartbeatAt: new Date(Date.now() - 60_000) } });
    gateway = { id: 'gw1' };
    const alerts = new AlertsService(prisma as any);
    svc = new TelemetryService(prisma as any, new GeofenceService(prisma as any), alerts, config, new SignalsService(prisma as any, alerts), new LiveViewersService(), new CollarConfigService(prisma as any, config));
    events = [];
    svc.getTelemetryStream(farm.id).subscribe((e) => events.push(e));
  });

  it('a fresh live packet is broadcast with its own position and time', async () => {
    const at = iso(-1000);
    await lora({ timestamp: at });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ latitude: INSIDE.latitude, longitude: INSIDE.longitude, lastSeenAt: at, zone: 'GREEN' });
  });

  it('a packet older than the animal\'s lastSeenAt is stored but not broadcast', async () => {
    await lora({ timestamp: iso(-1000) });
    events.length = 0;
    const r = await lora({ timestamp: iso(-30_000), latitude: 43.6501 });
    expect(r.success).toBe(true);
    expect(prisma.tables.telemetry).toHaveLength(2);
    expect(events).toHaveLength(0);
  });

  it('the same (bootId, seq) retried is answered but not broadcast again', async () => {
    await lora({ seq: 7, timestamp: iso(-1000) });
    expect(events).toHaveLength(1);
    await lora({ seq: 7, timestamp: iso(-500) });
    expect(events).toHaveLength(1);
  });

  it('a retried Wi-Fi ping (same device + timestamp) is not broadcast twice', async () => {
    const at = iso(-1000);
    await wifi({ timestamp: at });
    await wifi({ timestamp: at });
    expect(events).toHaveLength(1);
  });

  it('a queued (backfill) packet older than the live state is not broadcast; a newer one is the live state', async () => {
    await lora({ timestamp: iso(-1000) });
    events.length = 0;
    await lora({ backfill: true, timestamp: undefined, ageSec: 3 * 3600, latitude: 43.6502 });
    expect(events).toHaveLength(0);
    const at = iso(5000);
    await lora({ backfill: true, timestamp: at, latitude: 43.6503 });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ latitude: 43.6503, lastSeenAt: at });
  });

  it('a fresh pulse-only ping (no fix) is broadcast', async () => {
    const r = await wifi({ latitude: undefined, longitude: undefined, accuracy: undefined, heartRate: 70, timestamp: iso(-500) });
    expect(r.success).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ latitude: null, longitude: null, heartRate: 70 });
  });

  it('a fresh packet with a low accuracy or an UNKNOWN zone is broadcast', async () => {
    await lora({ accuracy: 999, timestamp: iso(-2000) });
    expect(events).toHaveLength(1);
    expect(events[0].zone).toBe('UNKNOWN');
    await prisma.animal.update({ where: { id: animal.id }, data: { activeGeofenceId: null } });
    await lora({ timestamp: iso(-1000) });
    expect(events).toHaveLength(2);
    expect(events[1].zone).toBe('UNKNOWN');
  });

  it('GPS_MANUAL: a fresh packet streams the operator\'s point, a retried one does not', async () => {
    await prisma.device.update({ where: { code: '11111111' }, data: { controlMode: 'GPS_MANUAL', controlActivityAt: new Date(), manualLatitude: 43.6501, manualLongitude: 51.158 } });
    await lora({ seq: 50, timestamp: iso(-1000) });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ latitude: 43.6501, longitude: 51.158, positionSource: 'MANUAL', controlMode: 'GPS_MANUAL' });
    await lora({ seq: 50, timestamp: iso(-900) });
    expect(events).toHaveLength(1);
  });

  describe('positionAt: the time of the position an event carries', () => {
    it('a fresh GPS fix: its ping time; a queued one that became the newest position: its own time', async () => {
      const at = iso(-1000);
      await lora({ timestamp: at });
      expect(events[0].positionAt).toBe(at);
      const later = iso(5000);
      await lora({ backfill: true, timestamp: later, latitude: 43.6503 });
      expect(events[1].positionAt).toBe(later);
    });

    it('a low-accuracy packet and a pulse-only ping carry no new position (null) though their lastSeenAt is newer', async () => {
      const fix = iso(-5000);
      await lora({ timestamp: fix });
      await lora({ accuracy: 999, timestamp: iso(-3000) });
      await wifi({ latitude: undefined, longitude: undefined, accuracy: undefined, heartRate: 70, timestamp: iso(-1000) });
      expect(events).toHaveLength(3);
      expect(events[1]).toMatchObject({ positionAt: null, lastSeenAt: expect.any(String) });
      expect(events[2].positionAt).toBeNull();
      // the stored position did not move either
      const a: any = await prisma.animal.findUnique({ where: { id: animal.id } });
      expect(new Date(a.lastSeenAt).toISOString()).toBe(fix);
    });

    it('GPS_MANUAL: the time of the operator\'s move (manualPositionAt, else controlModeSince); no point = null', async () => {
      const moved = new Date(Date.now() - 50_000);
      await prisma.device.update({ where: { code: '11111111' }, data: { controlMode: 'GPS_MANUAL', controlActivityAt: new Date(), manualLatitude: 43.6501, manualLongitude: 51.158, manualPositionAt: moved } });
      await lora({ seq: 60, timestamp: iso(-1000) });
      expect(events[0].positionAt).toBe(moved.toISOString());
      const since = new Date(Date.now() - 90_000);
      await prisma.device.update({ where: { code: '11111111' }, data: { manualPositionAt: null, controlModeSince: since } });
      await lora({ seq: 61, timestamp: iso(-800) });
      expect(events[1].positionAt).toBe(since.toISOString());
      await prisma.device.update({ where: { code: '11111111' }, data: { manualLatitude: null, manualLongitude: null } });
      await lora({ seq: 62, timestamp: iso(-600) });
      expect(events[2].positionAt).toBeNull();
    });
  });
});
