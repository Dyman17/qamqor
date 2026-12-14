import 'reflect-metadata';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AlertsService } from '../src/alerts/alerts.service';
import { CollarConfigService } from '../src/collar-config/collar-config.service';
import { DevicesService, toCollarDto } from '../src/devices/devices.service';
import { GeofenceService } from '../src/geofences/geofence.service';
import { SignalsService } from '../src/signals/signals.service';
import { DeviceTelemetryDto } from '../src/telemetry/dto/device-telemetry.dto';
import { LiveViewersService } from '../src/telemetry/live-viewers.service';
import { TelemetryService } from '../src/telemetry/telemetry.service';
import { FakePrisma } from './helpers/fake-prisma';

// 9a: the cell voltage of a collar comes with the time of ITS SAMPLE and the link it came over. The pair is written together, only from a
// newer measurement; a packet without a value erases nothing; an older packet after a newer one changes nothing; the heartbeat is another
// time. No charge level is ever computed (percent is null).
const SQUARE = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.165, 43.645], [51.165, 43.655], [51.15, 43.655], [51.15, 43.645]]] };
const INSIDE = { latitude: 43.65, longitude: 51.157 };
const MIN = 60_000;
const pick = (d: any): any => d['batt' + 'ery'];
const bat = (d: any) => pick(toCollarDto(d));

describe('collar voltage measurement (fake database)', () => {
  const prisma = new FakePrisma();
  const env: Record<string, string> = {};
  const config = { get: (k: string, d?: any) => env[k] ?? d } as unknown as ConfigService;
  let svc: TelemetryService, farm: any, gw: any, principal: any;
  let seq = 0;
  const dev = () => prisma.tables.device[0];
  const iso = (ms = 0) => new Date(Date.now() + ms).toISOString();
  const alertsOf = (t: string) => prisma.tables.alert.filter((a) => a.type === t);
  const load = () => prisma.device.findUnique({ where: { code: '11111111' }, include: { farm: true, animal: { include: { activeGeofence: true } } } });
  const lora = async (over: any = {}) => {
    seq++;
    const d: any = await load();
    return svc.processDeviceTelemetry(d, { code: '11111111', deviceId: d.deviceId, transport: 'LORA', accuracy: 5, rssi: -95, ...INSIDE, seq, bootId: 1, timestamp: iso(-1000), ...over } as any, { gateway: principal });
  };
  const wifi = async (over: any = {}) => {
    const d: any = await load();
    return svc.processDeviceTelemetry(d, { deviceId: d.deviceId, accuracy: 5, ...INSIDE, timestamp: iso(-1000), ...over } as any);
  };
  const listed = async () => (await new DevicesService(prisma as any).listDevices('u1', farm.id))[0];

  beforeEach(async () => {
    for (const t of Object.keys(prisma.tables)) prisma.tables[t] = [];
    for (const k of Object.keys(env)) delete env[k];
    env.TELEMETRY_STORE_MIN_SEC = '0';
    env.COLLAR_BATTERY_ENABLED = 'true';
    process.env.COLLAR_BATTERY_ENABLED = 'true';
    seq = 0;
    farm = await prisma.farm.create({ data: { name: 'F', ownerId: 'u1' } });
    const fence = await prisma.geofence.create({ data: { farmId: farm.id, name: 'pen', polygonJson: SQUARE } });
    const animal = await prisma.animal.create({ data: { farmId: farm.id, name: 'Mira', tagNumber: 'A-1', species: 'CATTLE', activeGeofenceId: fence.id } });
    await prisma.device.create({ data: { deviceId: 'QAM-11111111', code: '11111111', secretHash: 'x', farmId: farm.id, animalId: animal.id, status: 'ONLINE' } });
    gw = await prisma.gateway.create({ data: { farmId: farm.id, name: 'base', keyHash: 'k', keyPrefix: 'qgw_t' } });
    principal = { id: gw.id, farmId: farm.id, name: 'base', minIntervalSec: 60 };
    const alerts = new AlertsService(prisma as any);
    svc = new TelemetryService(prisma as any, new GeofenceService(prisma as any), alerts, config, new SignalsService(prisma as any, alerts), new LiveViewersService(), new CollarConfigService(prisma as any, config));
  });
  afterAll(() => { delete process.env.COLLAR_BATTERY_ENABLED; });

  it('the pair is written together: the voltage, the time of the SAMPLE and the link', async () => {
    const sample = iso(-3 * MIN);
    await lora({ batteryMv: 3800, timestamp: sample, backfill: true });
    expect(dev()).toMatchObject({ lastBatteryMv: 3800, batterySource: 'LORA' });
    expect(dev().batteryMeasuredAt.toISOString()).toBe(sample);
    const dto = await listed();
    expect(dto).toMatchObject({ batteryMv: 3800, battery: { mv: 3800, measuredAt: sample, source: 'LORA', percent: null } });
  });

  it('a plain (Wi-Fi) ping reports its own link', async () => {
    await wifi({ batteryMv: 3700 });
    expect(dev()).toMatchObject({ lastBatteryMv: 3700, batterySource: 'WIFI' });
    expect(pick(await listed())).toMatchObject({ mv: 3700, source: 'WIFI' });
  });

  it('a cellular packet reports CELL', async () => {
    await lora({ batteryMv: 3650, transport: 'CELL' });
    expect(dev().batterySource).toBe('CELL');
    expect(pick(await listed())).toMatchObject({ source: 'CELL' });
  });

  it('the time of the voltage is not the heartbeat: a queued sample leaves the heartbeat alone and keeps its own time', async () => {
    await lora({ batteryMv: 3900, timestamp: iso(-1000) });
    const beat = dev().lastHeartbeatAt;
    const old = iso(-20 * MIN);
    await lora({ batteryMv: 3000, timestamp: old, backfill: true });
    expect(dev().lastHeartbeatAt).toEqual(beat); // a queued packet is history: no heartbeat
    expect(dev().lastBatteryMv).toBe(3900);      // and an OLDER sample does not replace the newer voltage
  });

  it('a packet without a value erases nothing', async () => {
    await lora({ batteryMv: 3800, timestamp: iso(-60_000) });
    const before = { mv: dev().lastBatteryMv, at: dev().batteryMeasuredAt, src: dev().batterySource };
    await lora({ timestamp: iso(-1000) });
    await wifi({ timestamp: iso(-500) });
    expect({ mv: dev().lastBatteryMv, at: dev().batteryMeasuredAt, src: dev().batterySource }).toEqual(before);
    expect(pick(await listed())).not.toBeNull();
  });

  it('an older packet after a newer one changes nothing (no value, no time, no link, no alert)', async () => {
    await lora({ batteryMv: 3900, timestamp: iso(-1000) });
    const before = { mv: dev().lastBatteryMv, at: dev().batteryMeasuredAt, src: dev().batterySource };
    await lora({ batteryMv: 3000, timestamp: iso(-5 * MIN), transport: 'CELL', backfill: true });
    expect({ mv: dev().lastBatteryMv, at: dev().batteryMeasuredAt, src: dev().batterySource }).toEqual(before);
    expect(alertsOf('BATTERY_LOW')).toHaveLength(0);
  });

  it('an older sample that is NOT flagged as queued raises no low-voltage alert either', async () => {
    await lora({ batteryMv: 3900, timestamp: iso(-1000) });
    await lora({ batteryMv: 3000, timestamp: iso(-4 * MIN) });
    expect(dev().lastBatteryMv).toBe(3900);
    expect(alertsOf('BATTERY_LOW')).toHaveLength(0);
  });

  it('a sample with the same time is not newer', async () => {
    const t = iso(-2000);
    await lora({ batteryMv: 3900, timestamp: t });
    await lora({ batteryMv: 3100, timestamp: t });
    expect(dev().lastBatteryMv).toBe(3900);
  });

  it('a newer sample replaces the pair, a queued sample that is newer than the stored one does too', async () => {
    await lora({ batteryMv: 3900, timestamp: iso(-10 * MIN), backfill: true });
    await lora({ batteryMv: 3800, timestamp: iso(-5 * MIN), backfill: true });
    expect(dev().lastBatteryMv).toBe(3800);
    await lora({ batteryMv: 3700, timestamp: iso(-1000) });
    expect(dev().lastBatteryMv).toBe(3700);
  });

  it('a retransmitted packet (same bootId and seq) writes nothing a second time', async () => {
    await lora({ batteryMv: 3900, timestamp: iso(-2000), seq: 77 });
    dev().lastBatteryMv = 3123; // tampered marker
    await lora({ batteryMv: 3900, timestamp: iso(-2000), seq: 77 });
    expect(dev().lastBatteryMv).toBe(3123);
  });

  it('BATTERY_LOW follows only a measurement that was stored', async () => {
    await lora({ batteryMv: 3300, timestamp: iso(-1000) });
    expect(alertsOf('BATTERY_LOW')).toHaveLength(1);
  });

  describe('flag and limits', () => {
    it('flag off: a packet with the field is a 400, nothing is stored, the answer has battery: null', async () => {
      env.COLLAR_BATTERY_ENABLED = 'false';
      await expect(lora({ batteryMv: 3800 })).rejects.toBeInstanceOf(BadRequestException);
      expect(dev().batteryMeasuredAt ?? null).toBeNull();
      process.env.COLLAR_BATTERY_ENABLED = 'false';
      Object.assign(dev(), { lastBatteryMv: 3800, batteryMeasuredAt: new Date(), batterySource: 'LORA' });
      expect(pick(await listed())).toBeNull();
    });

    const pipe = new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true });
    const meta = { type: 'body' as const, metatype: DeviceTelemetryDto };
    const body = (mv: number) => ({ deviceId: 'QAM-1', latitude: 43.65, longitude: 51.15, accuracy: 5, timestamp: new Date().toISOString(), batteryMv: mv });
    it.each([[2499, false], [2500, true], [4500, true], [4501, false], [3800.5, false]])('DTO limit %p accepted=%p', async (mv, ok) => {
      if (ok) await expect(pipe.transform(body(mv), meta)).resolves.toBeDefined();
      else await expect(pipe.transform(body(mv), meta)).rejects.toMatchObject({ status: 400 });
    });

    it('a stored value outside 2500..4500, or a pair without a time or link, is not shown as a measurement', () => {
      const base = { deviceId: 'Q', animal: null, batteryMeasuredAt: new Date(), batterySource: 'LORA' };
      expect(bat({ ...base, lastBatteryMv: 2499 })).toBeNull();
      expect(bat({ ...base, lastBatteryMv: 4501 })).toBeNull();
      expect(bat({ ...base, lastBatteryMv: 3800, batteryMeasuredAt: null })).toBeNull(); // an old voltage without a time
      expect(bat({ ...base, lastBatteryMv: 3800, batterySource: null })).toBeNull();
      expect(bat({ ...base, lastBatteryMv: 3800, batterySource: 'USB' })).toBeNull();
      expect(bat({ ...base, lastBatteryMv: 3800 })).toMatchObject({ mv: 3800, percent: null });
      expect(bat({ ...base, lastBatteryMv: 2500 })).not.toBeNull();
      expect(bat({ ...base, lastBatteryMv: 4500 })).not.toBeNull();
      expect(bat({ deviceId: 'Q', animal: null })).toBeNull();
    });

    it('the old field batteryMv is unchanged by all of this', () => {
      expect(toCollarDto({ deviceId: 'Q', animal: null, lastBatteryMv: 3712 }).batteryMv).toBe(3712);
      expect(toCollarDto({ deviceId: 'Q', animal: null }).batteryMv).toBeNull();
    });

    it('percent is always null and nothing else in the answer is a charge level', () => {
      const dto = toCollarDto({ deviceId: 'Q', animal: null, lastBatteryMv: 3000, batteryMeasuredAt: new Date(), batterySource: 'CELL' });
      expect(pick(dto).percent).toBeNull();
      expect(Object.keys(pick(dto)).sort()).toEqual(['measuredAt', 'mv', 'percent', 'source']);
      expect(JSON.stringify(dto)).not.toMatch(/percent":\s*[0-9]|charge|level/i);
    });
  });
});
