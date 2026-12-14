import 'reflect-metadata';
import * as fs from 'fs';
import * as path from 'path';
import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { configureApp } from '../src/bootstrap';
import { loadAppConfig } from '../src/config/config';
import { PrismaService } from '../src/prisma/prisma.service';
import { RateLimitGuard, RateLimiterService } from '../src/common/rate-limit';
import { DeviceAuthGuard } from '../src/devices/device-auth.guard';
import { GatewayAuthGuard, GatewayRequiredGuard } from '../src/gateways/gateway-auth';
import { GatewaysService } from '../src/gateways/gateways.service';
import { GatewayConfigController } from '../src/gateways/gateway-config.controller';
import { TelemetryController } from '../src/telemetry/telemetry.controller';
import { TelemetryService } from '../src/telemetry/telemetry.service';
import { LiveViewersService } from '../src/telemetry/live-viewers.service';
import { GeofenceService } from '../src/geofences/geofence.service';
import { AlertsService } from '../src/alerts/alerts.service';
import { SignalsService } from '../src/signals/signals.service';
import { CollarConfigService, CFG_VALIDITY_SEC } from '../src/collar-config/collar-config.service';
import { DeviceGeofenceController } from '../src/collar-config/device-geofence.controller';
import { parseQlc1, crc32, MAX_BLOB_BYTES } from '../src/collar-config/config-blob';
import { DevicesService } from '../src/devices/devices.service';
import { hashToken } from '../src/common/tokens';
import { FARM_ROLES_KEY } from '../src/farms/roles.decorator';
import { GatewaysController } from '../src/gateways/gateways.controller';
import { DevicesController } from '../src/devices/devices.controller';
import { FakePrisma } from './helpers/fake-prisma';

const SQUARE = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.165, 43.645], [51.165, 43.655], [51.15, 43.655], [51.15, 43.645]]] };
const SQUARE_B = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.17, 43.645], [51.17, 43.655], [51.15, 43.655], [51.15, 43.645]]] };
const INSIDE = { latitude: 43.65, longitude: 51.157 };
const OUTSIDE = { latitude: 43.6552, longitude: 51.157 }; // RED
const CODE_A = '11111111';
const CODE_A2 = '44444444';
const CODE_B = '22222222';
const CODE_FREE = '33333333';

const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();
const ping = (over: any = {}): any => ({ timestamp: iso(), ...INSIDE, accuracy: 5, ...over });

describe('hardware-v1 phase 1+2 (branch hardware-v1, not in production)', () => {
  let app: NestExpressApplication;
  let base: string;
  const prisma = new FakePrisma();
  let config: ConfigService;
  const env: Record<string, string> = {};
  let gateways: GatewaysService;
  let collar: CollarConfigService;
  let signals: SignalsService;
  let alerts: AlertsService;
  let farmA: any, farmB: any, animalA: any, fenceA: any, devA: any;
  let keyA: string, keyB: string, gwA: any;
  let limiter: RateLimiterService;

  async function seed() {
    for (const t of Object.keys(prisma.tables)) prisma.tables[t] = [];
    farmA = await prisma.farm.create({ data: { name: 'A', ownerId: 'u1' } });
    farmB = await prisma.farm.create({ data: { name: 'B', ownerId: 'u2' } });
    fenceA = await prisma.geofence.create({ data: { farmId: farmA.id, name: 'pen A', polygonJson: SQUARE } });
    const fenceB = await prisma.geofence.create({ data: { farmId: farmB.id, name: 'pen B', polygonJson: SQUARE_B } });
    animalA = await prisma.animal.create({ data: { farmId: farmA.id, name: 'Mira', tagNumber: 'A-1', species: 'CATTLE', activeGeofenceId: fenceA.id } });
    const animalB = await prisma.animal.create({ data: { farmId: farmB.id, name: 'Bora', tagNumber: 'B-1', species: 'SHEEP', activeGeofenceId: fenceB.id } });
    devA = await prisma.device.create({ data: { deviceId: `QAM-${CODE_A}`, code: CODE_A, secretHash: 'x1', farmId: farmA.id, animalId: animalA.id, status: 'ONLINE', lastHeartbeatAt: new Date(Date.now() - 60_000) } });
    await prisma.device.create({ data: { deviceId: `QAM-${CODE_A2}`, code: CODE_A2, secretHash: 'x4', farmId: farmA.id } });
    await prisma.device.create({ data: { deviceId: `QAM-${CODE_B}`, code: CODE_B, secretHash: 'x2', farmId: farmB.id, animalId: animalB.id } });
    await prisma.device.create({ data: { deviceId: `QAM-${CODE_FREE}`, code: CODE_FREE, secretHash: 'x3' } });
    const a = await gateways.create(farmA.id, { name: 'base A' });
    const b = await gateways.create(farmB.id, { name: 'base B' });
    keyA = a.key; keyB = b.key; gwA = a.gateway;
  }

  beforeAll(async () => {
    env.TELEMETRY_STORE_MIN_SEC = '0';
    config = { get: (k: string, d?: any) => env[k] ?? d } as any;
    gateways = new GatewaysService(prisma as any);
    alerts = new AlertsService(prisma as any);
    signals = new SignalsService(prisma as any, alerts);
    collar = new CollarConfigService(prisma as any, config);
    const telemetry = new TelemetryService(prisma as any, new GeofenceService(prisma as any), alerts, config, signals, new LiveViewersService(), collar);

    @Module({
      controllers: [TelemetryController, DeviceGeofenceController, GatewayConfigController],
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: config },
        { provide: TelemetryService, useValue: telemetry },
        { provide: CollarConfigService, useValue: collar },
        RateLimiterService, RateLimitGuard, DeviceAuthGuard, GatewayAuthGuard, GatewayRequiredGuard,
      ],
    })
    class TestModule {}
    app = await NestFactory.create<NestExpressApplication>(TestModule, { bodyParser: false, logger: false });
    configureApp(app, loadAppConfig({ NODE_ENV: 'test' }));
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    limiter = app.get(RateLimiterService);
  });
  afterAll(async () => { await app?.close(); });
  beforeEach(async () => {
    limiter.limiter.reset();
    for (const k of Object.keys(env)) if (k !== 'TELEMETRY_STORE_MIN_SEC') delete env[k];
    await seed();
  });

  const post = async (body: any, key?: string) => {
    const r = await fetch(`${base}/api/v1/device/telemetry`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify(body),
    });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  const lora = (code: string, over: any = {}, key?: string) => post({ code, transport: 'LORA', ...ping(), ...over }, key ?? keyA);
  const rows = (code = CODE_A) => prisma.tables.telemetry.filter((t) => t.deviceId === `QAM-${code}`);
  const dev = (code = CODE_A) => prisma.tables.device.find((d) => d.code === code);
  const get = (qs: string, headers: Record<string, string> = {}, key?: string) =>
    fetch(`${base}/api/v1/device/geofence${qs}`, { headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers } });

  // ------------------------------------------------------------------ legacy and table 2.11
  describe('table 2.11', () => {
    it('old JSON, no Authorization: transport WIFI, no cfg, the old constant configVersion', async () => {
      const r = await post({ code: CODE_A, ...ping() });
      expect(r.status).toBe(200);
      expect(r.json).not.toHaveProperty('cfg');
      expect(r.json.configVersion).toBe(1);
      expect(r.json.code).toBe(CODE_A);
      expect(rows()).toHaveLength(1);
      expect(rows()[0]).not.toHaveProperty('transport');
      expect(dev().lastTransport).toBeUndefined();
    });

    it('Wi-Fi ping with transport LORA and no gateway key: 400 VALIDATION, nothing is created', async () => {
      const before = prisma.tables.device.length;
      const known = await post({ code: CODE_A, transport: 'LORA', ...ping() });
      expect(known.status).toBe(400);
      expect(known.json.error).toBe('VALIDATION');
      const unknown = await post({ code: '99999999', transport: 'LORA', ...ping() });
      expect(unknown.status).toBe(400);
      expect(prisma.tables.device).toHaveLength(before);
      expect(rows()).toHaveLength(0);
    });

    it('a bad or malformed key is "no gateway": LORA stays 400', async () => {
      expect((await lora(CODE_A, {}, 'qgw_' + 'A'.repeat(43))).status).toBe(400);
      expect((await lora(CODE_A, {}, 'not-a-key')).status).toBe(400);
    });

    it('a packet with an unknown field is 400, also inside events', async () => {
      expect((await lora(CODE_A, { surprise: 1 })).status).toBe(400);
      expect((await lora(CODE_A, { events: [{ type: 'ZONE', ageSec: 5, extra: true }] })).status).toBe(400);
      expect((await lora(CODE_A, { events: [{ type: 'NOPE', ageSec: 5 }] })).status).toBe(400);
      expect((await lora(CODE_A, { events: Array.from({ length: 21 }, () => ({ type: 'ZONE', ageSec: 1 })) })).status).toBe(400);
      expect(rows()).toHaveLength(0);
    });

    it('LoRa rssi -141 is accepted without signal; the Wi-Fi signal range is unchanged (-131 is 400, -130 ok)', async () => {
      const r = await lora(CODE_A, { rssi: -141, snr: -12.5, seq: 1, bootId: 1 });
      expect(r.status).toBe(200);
      expect(rows()[0]).toMatchObject({ rssi: -141, snr: -12.5, transport: 'LORA', gatewayId: gwA.id });
      expect(dev().signal).toBe(-141);
      expect((await post({ code: CODE_A, ...ping({ signal: -131 }) })).status).toBe(400);
      expect((await lora(CODE_A, { signal: -131, seq: 2, bootId: 1 })).status).toBe(400);
      expect((await post({ code: CODE_A, ...ping({ signal: -130 }) })).status).toBe(200);
      expect((await lora(CODE_A, { rssi: -151 })).status).toBe(400);
      expect((await lora(CODE_A, { rssi: 1 })).status).toBe(400);
    });

    it('same (bootId, seq) again: 200, no second row, the collar-reported signal is not counted twice, no alert', async () => {
      // A LoRa collar decides about its signals itself: the server neither predicts nor counts them, it only records what the collar reports (events).
      const spyLimits = jest.spyOn(signals, 'applyLimits');
      const spyRecord = jest.spyOn(signals, 'recordDelivered');
      const spyAlert = jest.spyOn(alerts, 'triggerGeofenceBreach');
      const p = { ...OUTSIDE, seq: 7, bootId: 3, timestamp: iso(), events: [{ type: 'SIGNAL', level: 'SOUND', ageSec: 5 }] };
      const first = await lora(CODE_A, p);
      expect(first.status).toBe(200);
      expect(first.json.sound).toBe(false); // was true: the server's prediction was sent as an instruction
      expect(first.json.vibrate).toBe(false);
      expect(spyLimits).not.toHaveBeenCalled();
      expect(spyRecord).toHaveBeenCalledTimes(1);
      expect(prisma.tables.signalEvent).toHaveLength(1);
      expect(spyAlert).toHaveBeenCalledTimes(1);
      const again = await lora(CODE_A, { ...p, timestamp: iso(1500) }); // the base retransmits with a new time
      expect(again.status).toBe(200);
      expect(again.json.sound).toBe(false);
      expect(again.json.vibrate).toBe(false);
      expect(rows()).toHaveLength(1);
      expect(spyRecord).toHaveBeenCalledTimes(1);
      expect(prisma.tables.signalEvent).toHaveLength(1);
      expect(spyAlert).toHaveBeenCalledTimes(1);
      spyLimits.mockRestore();
      spyRecord.mockRestore();
      spyAlert.mockRestore();
    });

    it('backfill, 3 h old: stored, lastSeenAt not moved back, no signals, device status untouched', async () => {
      const lastSeen = new Date(Date.now() - 60_000);
      await prisma.animal.update({ where: { id: animalA.id }, data: { lastSeenAt: lastSeen } });
      const beatBefore = dev().lastHeartbeatAt;
      const spyLimits = jest.spyOn(signals, 'applyLimits');
      const r = await lora(CODE_A, { ...OUTSIDE, timestamp: undefined, ageSec: 3 * 3600, backfill: true, seq: 1, bootId: 1 });
      expect(r.status).toBe(200);
      expect(r.json.sound).toBe(false);
      expect(r.json.vibrate).toBe(false);
      expect(spyLimits).not.toHaveBeenCalled();
      expect(new Date(prisma.tables.animal.find((a) => a.id === animalA.id).lastSeenAt).getTime()).toBe(lastSeen.getTime());
      expect(rows()).toHaveLength(1);
      expect(rows()[0].backfill).toBe(true);
      expect(Date.now() - rows()[0].timestamp.getTime()).toBeGreaterThan(3 * 3600_000 - 5000);
      expect(dev().lastHeartbeatAt).toBe(beatBefore);
      spyLimits.mockRestore();
    });

    it('backfill: the breach alert carries the real event time, still no signal', async () => {
      await prisma.animal.update({ where: { id: animalA.id }, data: { lastSeenAt: new Date(Date.now() - 5 * 3600_000) } });
      const r = await lora(CODE_A, { ...OUTSIDE, timestamp: undefined, ageSec: 3 * 3600, backfill: true, seq: 2, bootId: 1 });
      expect(r.status).toBe(200);
      expect(r.json.sound).toBe(false);
      const alert = prisma.tables.alert.find((a) => a.type === 'GEOFENCE_BREACH');
      expect(alert).toBeDefined();
      expect(Date.now() - new Date(alert.createdAt).getTime()).toBeGreaterThan(3 * 3600_000 - 5000);
      expect(prisma.tables.signalEvent).toHaveLength(0);
    });

    it('age window: ageSec 700 without backfill is 400, with backfill ok; 86401 is 400; timestamp wins over ageSec', async () => {
      expect((await lora(CODE_A, { timestamp: undefined, ageSec: 700 })).status).toBe(400);
      expect((await lora(CODE_A, { timestamp: undefined, ageSec: 700, backfill: true, seq: 3, bootId: 1 })).status).toBe(200);
      expect((await lora(CODE_A, { timestamp: undefined, ageSec: 86401, backfill: true })).status).toBe(400);
      const stamp = iso(-30_000);
      await lora(CODE_A, { timestamp: stamp, ageSec: 100, seq: 9, bootId: 9 });
      expect(rows().find((t) => t.seq === 9).timestamp.toISOString()).toBe(stamp);
      await lora(CODE_A, { timestamp: undefined, ageSec: 120, seq: 10, bootId: 9 });
      const derived = rows().find((t) => t.seq === 10).timestamp.getTime();
      expect(Math.abs(Date.now() - 120_000 - derived)).toBeLessThan(5000);
    });

    it('key of farm A, code of farm B (or unclaimed / unknown): 403 GATEWAY_FORBIDDEN_DEVICE, nothing created', async () => {
      const before = prisma.tables.device.length;
      for (const code of [CODE_B, CODE_FREE, '99999999']) {
        const r = await lora(code);
        expect(r.status).toBe(403);
        expect(r.json.error).toBe('GATEWAY_FORBIDDEN_DEVICE');
        expect(r.json.code).toBe(code); // device protocol: the request's code is echoed
      }
      expect(prisma.tables.device).toHaveLength(before);
      expect(prisma.tables.telemetry.filter((t) => t.deviceId === `QAM-${CODE_B}`)).toHaveLength(0);
      expect((await lora(CODE_B, { seq: 1, bootId: 1 }, keyB)).status).toBe(200);
    });

    it('new optional fields are stored; the device row follows (only gateway packets write the link state)', async () => {
      const r = await lora(CODE_A, { rssi: -97, snr: 4, seq: 11, bootId: 4294967295, activity: 42, motionState: 'WALKING', temperatureC: 21.5, autonomous: true, ackCmd: 5, cfgVersion: 0, events: [{ type: 'SIGNAL', level: 'SOUND', zone: 'YELLOW', ageSec: 30 }] });
      expect(r.status).toBe(200);
      const row = rows()[0];
      expect(row).toMatchObject({ seq: 11, bootId: 4294967295n, activity: 42, motionState: 'WALKING', temperatureC: 21.5, autonomous: true, cfgVersion: 0n });
      expect(row.events).toHaveLength(1);
      expect(row.events[0]).toMatchObject({ type: 'SIGNAL', level: 'SOUND', zone: 'YELLOW' });
      expect(Math.abs(new Date(row.events[0].at).getTime() - (Date.now() - 30_000))).toBeLessThan(5000);
      expect(dev()).toMatchObject({ lastTransport: 'LORA', lastGatewayId: gwA.id, lastRssi: -97, lastSnr: 4, lastSeq: 11, lastBootId: 4294967295n, lastActivity: 42, lastTemperatureC: 21.5 });
      expect(dev().autonomousSince).toBeInstanceOf(Date);
    });

    it('integer ranges: seq uint16, bootId uint32, both or neither', async () => {
      expect((await lora(CODE_A, { seq: 65535, bootId: 0 })).status).toBe(200);
      expect((await lora(CODE_A, { seq: 65536, bootId: 0 })).status).toBe(400);
      expect((await lora(CODE_A, { seq: 1, bootId: 4294967296 })).status).toBe(400);
      expect((await lora(CODE_A, { seq: -1, bootId: 0 })).status).toBe(400);
      expect((await lora(CODE_A, { seq: 5 })).status).toBe(400);
      expect((await lora(CODE_A, { bootId: 5 })).status).toBe(400);
      expect((await lora(CODE_A, { seq: 1.5, bootId: 1 })).status).toBe(400);
    });
  });

  // ------------------------------------------------------------------ batteryMv
  describe('batteryMv', () => {
    it('is an unknown field (400) while COLLAR_BATTERY_ENABLED is off, also on a Wi-Fi ping', async () => {
      expect((await lora(CODE_A, { batteryMv: 3900 })).status).toBe(400);
      expect((await post({ code: CODE_A, ...ping({ batteryMv: 3900 }) })).status).toBe(400);
      expect(rows()).toHaveLength(0);
    });
    it('is accepted (range 2500..4500) when it is on, and kept', async () => {
      env.COLLAR_BATTERY_ENABLED = 'true';
      expect((await lora(CODE_A, { batteryMv: 3900, seq: 1, bootId: 1 })).status).toBe(200);
      expect(rows()[0].batteryMv).toBe(3900);
      expect(dev().lastBatteryMv).toBe(3900);
      expect((await lora(CODE_A, { batteryMv: 2499 })).status).toBe(400);
      expect((await lora(CODE_A, { batteryMv: 4501 })).status).toBe(400);
    });
  });

  // ------------------------------------------------------------------ replay / dedupe state
  describe('dedupe and replay state', () => {
    it('20 concurrent copies of one packet: exactly one row, the reported signal counted once, all answered 200', async () => {
      const spyLimits = jest.spyOn(signals, 'applyLimits');
      const spyRecord = jest.spyOn(signals, 'recordDelivered');
      const p = { ...OUTSIDE, seq: 500, bootId: 77, events: [{ type: 'SIGNAL', level: 'SOUND', ageSec: 5 }] };
      const all = await Promise.all(Array.from({ length: 20 }, () => lora(CODE_A, p)));
      expect(all.every((r) => r.status === 200)).toBe(true);
      expect(rows().filter((t) => t.seq === 500 && t.bootId === 77n)).toHaveLength(1);
      expect(spyRecord).toHaveBeenCalledTimes(1); // one decision about the packet's signals (was: one applyLimits call)
      expect(prisma.tables.signalEvent).toHaveLength(1);
      expect(spyLimits).not.toHaveBeenCalled(); // the server makes no signal decision of its own for a LoRa collar
      expect(all.filter((r) => r.json.sound === true)).toHaveLength(0); // and instructs nobody to sound
      spyRecord.mockRestore();
      spyLimits.mockRestore();
    });

    it('different seq or different bootId are different packets', async () => {
      await lora(CODE_A, { seq: 1, bootId: 1 });
      await lora(CODE_A, { seq: 2, bootId: 1, timestamp: iso(1000) });
      await lora(CODE_A, { seq: 1, bootId: 2, timestamp: iso(2000) });
      expect(rows()).toHaveLength(3);
    });

    it('a repeated (bootId, seq) is a duplicate however old the first copy: no seq wrap inside a boot, no replay hole', async () => {
      const old = new Date(Date.now() - 30 * 24 * 3600_000);
      await prisma.telemetry.create({ data: { deviceId: `QAM-${CODE_A}`, timestamp: old, seq: 42, bootId: 8n, claimedAt: old, processedAt: old } });
      const r = await lora(CODE_A, { seq: 42, bootId: 8 });
      expect(r.status).toBe(200);
      expect(r.json.sound).toBe(false);
      expect(rows()).toHaveLength(1);
      expect(rows()[0]).toMatchObject({ seq: 42, bootId: 8n, timestamp: old }); // the old row keeps its key
      expect(dev().lastSeq ?? null).toBeNull(); // a duplicate does not touch the device
      // the next boot restarts the counter
      expect((await lora(CODE_A, { seq: 42, bootId: 9, timestamp: iso(1000) })).status).toBe(200);
      expect(rows()).toHaveLength(2);
    });

    it('a plain Wi-Fi ping cannot drive the LoRa replay state: link-only fields need a key, the state stays', async () => {
      await lora(CODE_A, { seq: 10, bootId: 5, rssi: -100 });
      for (const extra of [{ seq: 11, bootId: 5 }, { bootId: 6 }, { rssi: -50 }, { snr: 1 }, { backfill: true }, { ageSec: 5 }, { autonomous: true }, { events: [{ type: 'ZONE', ageSec: 1 }] }]) {
        const r = await post({ code: CODE_A, ...ping({ timestamp: iso(2000) }), ...extra });
        expect(r.status).toBe(400);
      }
      const plain = await post({ code: CODE_A, ...ping({ timestamp: iso(3000) }) });
      expect(plain.status).toBe(200);
      expect(dev()).toMatchObject({ lastSeq: 10, lastBootId: 5n, lastTransport: 'LORA', lastGatewayId: gwA.id, lastRssi: -100 });
      expect(rows().filter((t) => t.seq != null)).toHaveLength(1); // nothing pre-claimed a (bootId, seq) key
      expect(rows().find((t) => t.seq == null)).not.toHaveProperty('gatewayId');
    });

    it('the database has the unique key and the migration is additive', () => {
      const schema = fs.readFileSync(path.join(__dirname, '..', 'prisma', 'schema.prisma'), 'utf8');
      expect(schema).toMatch(/@@unique\(\[deviceId, bootId, seq\]/);
      expect(schema).toMatch(/bootId\s+BigInt\?/);
      const mig = (d: string) => fs.readFileSync(path.join(__dirname, '..', 'prisma', 'migrations', d, 'migration.sql'), 'utf8');
      const sql = mig('0016_hardware_v1_gateway_telemetry');
      // the unique index is built by its own single-statement migration, CONCURRENTLY (no write lock on "telemetry")
      expect(mig('0019_telemetry_dedupe_unique')).toMatch(/CREATE UNIQUE INDEX CONCURRENTLY "telemetry_deviceId_bootId_seq_key" ON "telemetry"\("deviceId", "bootId", "seq"\);/);
      expect(sql).not.toMatch(/CREATE (UNIQUE )?INDEX[^;]*ON "telemetry"/);
      expect(sql).toMatch(/"bootId" BIGINT[,;]/);
      expect(sql).not.toMatch(/DROP |ALTER COLUMN|RENAME|SET NOT NULL|TRUNCATE|DELETE FROM/i);
      // every column added to an existing table is nullable, except geofences.revision (NOT NULL DEFAULT 1)
      const added = [...sql.matchAll(/ADD COLUMN\s+"(\w+)"\s+([A-Za-z0-9 "()]+?)[,;]\s*$/gm)];
      expect(added.length).toBeGreaterThan(30);
      for (const [, name, type] of added) {
        if (name === 'revision') expect(type).toMatch(/NOT NULL DEFAULT 1/);
        else expect(type).not.toMatch(/NOT NULL/);
      }
    });
  });

  // ------------------------------------------------------------------ cfg in telemetry responses
  describe('cfg in the telemetry response', () => {
    it('extended ping: cfg {version, hasFence}; stale only when the collar reported a version; the ack is stored at once', async () => {
      const r = await lora(CODE_A, { seq: 1, bootId: 1 });
      expect(r.json.cfg).toEqual({ version: 1, hasFence: true });
      expect(r.json.configVersion).toBe(1);
      const same = await lora(CODE_A, { seq: 2, bootId: 1, cfgVersion: 1 });
      expect(same.json.cfg).toEqual({ version: 1, hasFence: true, stale: false });
      expect(dev().cfgAckVersion).toBe(1n);
      const old = await lora(CODE_A, { seq: 3, bootId: 1, cfgVersion: 0 });
      expect(old.json.cfg.stale).toBe(true);
      expect(dev().cfgAckVersion).toBe(0n);
    });
    it('a device without an animal has no fence; the version does not move', async () => {
      const r = await lora(CODE_A2, { seq: 1, bootId: 1 });
      expect(r.json.cfg).toEqual({ version: 0, hasFence: false });
      expect(dev(CODE_A2).cfgVersion ?? null).toBeNull();
    });
  });

  // ------------------------------------------------------------------ GET /device/geofence
  describe('GET /api/v1/device/geofence', () => {
    it('a base key of the farm gets the fence: code echo, QLC1 blob, CRC, ETag, 304', async () => {
      const r = await get(`?code=${CODE_A}`, {}, keyA);
      expect(r.status).toBe(200);
      const body: any = await r.json();
      expect(body.code).toBe(CODE_A);
      expect(body).toMatchObject({ hasFence: true, species: 'CATTLE', reason: null, configVersion: 1, revision: 1 });
      expect(body.blob).toMatchObject({ format: 'QLC1' });
      const buf = Buffer.from(body.blob.base64, 'base64');
      expect(buf.length).toBe(body.blob.sizeBytes);
      expect(buf.length).toBe(12 + 8 * 4);
      expect(buf.length).toBeLessThanOrEqual(MAX_BLOB_BYTES);
      expect(body.blob.crc32).toBe(crc32(buf).toString(16).padStart(8, '0'));
      const f = parseQlc1(buf);
      expect(f.configVersion).toBe(body.configVersion);
      expect(f.policyFlags).toBe(0); // signals OFF by default
      expect(f.validUntil).toBe(body.validUntil);
      expect(f.validUntil).toBeGreaterThan(Date.now() / 1000 + CFG_VALIDITY_SEC - 120);
      expect(f.vertices).toHaveLength(4);
      expect(body.fence).toMatchObject({ originalVertices: 4, vertices: 4, maxDeviationM: 0 });
      expect(body.mode).toMatchObject({ controlMode: 'AUTO', autoSignals: false, zoneAuthority: 'SERVER' });
      const etag = r.headers.get('etag') as string;
      expect(etag).toMatch(/^"[0-9a-f]{16}"$/);
      const nm = await get(`?code=${CODE_A}`, { 'if-none-match': etag }, keyA);
      expect(nm.status).toBe(304);
      expect(await nm.text()).toBe('');
      expect((await get(`?code=${CODE_A}`, { 'if-none-match': `W/${etag}` }, keyA)).status).toBe(304);
      expect((await get(`?code=${CODE_A}`, { 'if-none-match': '"other"' }, keyA)).status).toBe(200);
    });

    it('tenant safety: foreign, unclaimed and unknown codes are 403 for a base; GET never creates a device', async () => {
      const before = prisma.tables.device.length;
      for (const code of [CODE_B, CODE_FREE, '99999999']) {
        const r = await get(`?code=${code}`, {}, keyA);
        expect(r.status).toBe(403);
        expect(((await r.json()) as any).code).toBe('GATEWAY_FORBIDDEN_DEVICE');
      }
      expect((await get(`?code=${CODE_B}`, {}, keyB)).status).toBe(200);
      expect(prisma.tables.device).toHaveLength(before);
    });

    it('without a base key the border is not given out (the 8-digit code is not a secret) unless the flag says so', async () => {
      const r = await get(`?code=${CODE_A}`);
      expect(r.status).toBe(403);
      expect(((await r.json()) as any).code).toBe('GATEWAY_KEY_REQUIRED');
      env.COLLAR_GEOFENCE_BY_CODE = 'true';
      const ok = await get(`?code=${CODE_A}`);
      expect(ok.status).toBe(200);
      expect(((await ok.json()) as any).code).toBe(CODE_A);
      const before = prisma.tables.device.length;
      expect((await get('?code=99999999')).status).toBe(404);
      expect(prisma.tables.device).toHaveLength(before);
    });

    it('bad input: no code / malformed code 400; header and query that disagree 400', async () => {
      expect((await get('', {}, keyA)).status).toBe(400);
      expect((await get('?code=1234', {}, keyA)).status).toBe(400);
      expect((await get(`?code=${CODE_A}`, { 'x-device-code': CODE_B }, keyA)).status).toBe(400);
    });

    it('rate limit like telemetry: 120 per code per minute, then 429', async () => {
      let last = 0;
      for (let i = 0; i < 121; i++) last = (await get(`?code=${CODE_A}`, {}, keyA)).status;
      expect(last).toBe(429);
    });

    it('policyFlags follow the mode: signals only with the explicit per-device opt-in; MANUAL = bit1; GPS_MANUAL = shadow', async () => {
      const flags = async () => {
        limiter.limiter.reset();
        const body: any = await (await get(`?code=${CODE_A}`, {}, keyA)).json();
        return parseQlc1(Buffer.from(body.blob.base64, 'base64')).policyFlags;
      };
      expect(await flags()).toBe(0);
      expect(dev().cfgVersion).toBe(1n);
      await new DevicesService(prisma as any).setAutonomousSignals(farmA.id, `QAM-${CODE_A}`, true);
      expect(await flags()).toBe(1);
      expect(dev().cfgVersion).toBe(2n); // the changed flags are a new config version
      await prisma.device.update({ where: { id: devA.id }, data: { controlMode: 'MANUAL', controlActivityAt: new Date() } });
      expect(await flags()).toBe(2);
      await prisma.device.update({ where: { id: devA.id }, data: { controlMode: 'GPS_MANUAL', controlActivityAt: new Date() } });
      limiter.limiter.reset();
      const body: any = await (await get(`?code=${CODE_A}`, {}, keyA)).json();
      expect(parseQlc1(Buffer.from(body.blob.base64, 'base64')).policyFlags).toBe(0);
      expect(body.mode).toMatchObject({ controlMode: 'GPS_MANUAL', autoSignals: false, zoneAuthority: 'SERVER' });
      const v = dev().cfgVersion;
      await prisma.device.update({ where: { id: devA.id }, data: { controlMode: 'AUTO', autonomousSignals: false } });
      expect(await flags()).toBe(0);
      expect(dev().cfgVersion).toBe(v); // identical content as the version the collar already holds: no new version
    });

    it('GET /gateway/config: 401 without a key; with a key only the farm\'s collars and their versions', async () => {
      expect((await fetch(`${base}/api/v1/gateway/config`)).status).toBe(401);
      const r = await fetch(`${base}/api/v1/gateway/config`, { headers: { authorization: `Bearer ${keyA}` } });
      expect(r.status).toBe(200);
      const body: any = await r.json();
      expect(body.apiLevel).toBe(2);
      expect(body.devices.map((d: any) => d.code).sort()).toEqual([CODE_A, CODE_A2]);
      expect(body.devices.find((d: any) => d.code === CODE_A)).toMatchObject({ hasFence: true, cfgVersion: 1 });
      expect(JSON.stringify(body)).not.toContain(CODE_B);
    });
  });

  // ------------------------------------------------------------------ version scheme
  describe('config version', () => {
    const fresh = async () =>
      prisma.device.findUnique({ where: { id: devA.id }, include: { farm: true, animal: { include: { activeGeofence: true } } } }) as Promise<any>;

    it('monotonic across A -> B -> A, stable when nothing changes', async () => {
      const t0 = Date.now();
      const v1 = (await collar.resolve(await fresh(), t0)).version;
      expect((await collar.resolve(await fresh(), t0 + 1000)).version).toBe(v1);
      await prisma.geofence.update({ where: { id: fenceA.id }, data: { polygonJson: SQUARE_B, revision: { increment: 1 } } });
      const v2 = (await collar.resolve(await fresh(), t0 + 2000)).version;
      await prisma.geofence.update({ where: { id: fenceA.id }, data: { polygonJson: SQUARE, revision: { increment: 1 } } });
      const v3 = (await collar.resolve(await fresh(), t0 + 3000)).version;
      expect([v1, v2, v3]).toEqual([1, 2, 3]);
      expect(prisma.tables.geofence.find((g) => g.id === fenceA.id).revision).toBe(3);
    });

    it('30 concurrent resolvers of a never-built device settle on ONE version and one blob', async () => {
      const results = await Promise.all(Array.from({ length: 30 }, async () => collar.resolve(await fresh(), Date.now())));
      expect(new Set(results.map((r) => r.version))).toEqual(new Set([1]));
      expect(new Set(results.map((r) => r.blob!.toString('hex'))).size).toBe(1);
      expect(dev().cfgVersion).toBe(1n);
    });

    it('validUntil: long validity, renewed (as a new version) only when under half is left', async () => {
      const t0 = Date.now();
      const first = await collar.resolve(await fresh(), t0);
      expect(first.validUntil).toBe(Math.floor(t0 / 1000) + CFG_VALIDITY_SEC);
      const week = 7 * 24 * 3600_000;
      const mid = await collar.resolve(await fresh(), t0 + week - 3600_000);
      expect(mid.version).toBe(first.version);
      expect(mid.validUntil).toBe(first.validUntil);
      expect(mid.blob!.equals(first.blob!)).toBe(true);
      const renewed = await collar.resolve(await fresh(), t0 + week + 3600_000);
      expect(renewed.version).toBe(first.version + 1);
      expect(renewed.validUntil).toBe(Math.floor((t0 + week + 3600_000) / 1000) + CFG_VALIDITY_SEC);
      const again = await collar.resolve(await fresh(), t0 + week + 2 * 3600_000);
      expect(again.version).toBe(renewed.version); // no churn: one renewal per half validity
    });

    it('same inputs give the same blob and hash; a changed cap or species changes the ETag, not the blob', async () => {
      const t0 = Date.now();
      const a = await collar.resolve(await fresh(), t0);
      const b = await collar.resolve(await fresh(), t0);
      expect(a.blob!.equals(b.blob!)).toBe(true);
      expect(a.blobHash).toBe(b.blobHash);
      const e1 = (await collar.describe(await fresh(), t0)).etag;
      expect((await collar.describe(await fresh(), t0 + 1)).etag).toBe(e1);
      await prisma.signalLimit.create({ data: { farmId: farmA.id, level: 'SOUND', dailyLimit: 12, unlimited: false } });
      const d2 = await collar.describe(await fresh(), t0 + 2);
      expect(d2.etag).not.toBe(e1);
      expect(d2.body.profile.signals.dailyCapSound).toBe(12);
      expect(d2.body.configVersion).toBe(a.version);
      await prisma.animal.update({ where: { id: animalA.id }, data: { species: 'SHEEP' } });
      const d3 = await collar.describe(await fresh(), t0 + 3);
      expect(d3.etag).not.toBe(d2.etag);
      expect(d3.body.species).toBe('SHEEP');
    });

    it('an invalid or impossible fence gives hasFence=false with a reason, never a blob', async () => {
      const bow = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.165, 43.655], [51.165, 43.645], [51.15, 43.655], [51.15, 43.645]]] };
      await prisma.geofence.update({ where: { id: fenceA.id }, data: { polygonJson: bow } });
      const r = await collar.describe(await fresh(), Date.now());
      expect(r.body).toMatchObject({ hasFence: false, blob: null, fence: null, reason: 'INVALID_BOUNDARY' });
      await prisma.geofence.update({ where: { id: fenceA.id }, data: { polygonJson: { type: 'Polygon', coordinates: [[[50, 43], [52, 43], [51, 44.5], [50, 43]]] } } });
      const big = await collar.describe(await fresh(), Date.now());
      expect(big.body).toMatchObject({ hasFence: false, blob: null, reason: 'EXTENT_TOO_LARGE' });
    });
  });

  // ------------------------------------------------------------------ gateway keys
  describe('gateway keys', () => {
    it('the key is shown once, only its hash is stored, lists/gets never contain it', async () => {
      const created = await gateways.create(farmA.id, { name: 'extra', lat: 43.6, lng: 51.1 });
      expect(created.key).toMatch(/^qgw_[A-Za-z0-9_-]{43}$/);
      const row = prisma.tables.gateway.find((g) => g.id === created.gateway.id);
      expect(row.keyHash).toBe(hashToken(created.key));
      expect(JSON.stringify(row)).not.toContain(created.key);
      expect(row.keyPrefix).toBe(created.key.slice(0, 8));
      const seen = JSON.stringify([await gateways.list(farmA.id), await gateways.get(farmA.id, created.gateway.id), created.gateway]);
      expect(seen).not.toContain(created.key);
      expect(seen).not.toContain(row.keyHash);
      expect(seen).not.toMatch(/keyHash/);
    });

    it('never logged: not by the ping path, not by the error filter, not by the gateway service', async () => {
      const lines: string[] = [];
      const grab = (...a: any[]) => { lines.push(a.map(String).join(' ')); };
      const spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((m) => jest.spyOn(Logger.prototype, m).mockImplementation(grab));
      const con = (['log', 'warn', 'error', 'info', 'debug'] as const).map((m) => jest.spyOn(console, m).mockImplementation(grab));
      const g = await gateways.create(farmA.id, { name: 'logcheck' });
      await lora(CODE_A, { seq: 1, bootId: 1 }, g.key);
      await lora(CODE_B, {}, g.key); // a 403
      await lora(CODE_A, { bogus: 1 }, g.key); // a 400
      const rot = await gateways.rotateKey(farmA.id, g.gateway.id);
      await lora(CODE_A, {}, g.key); // the old key now fails
      await gateways.revoke(farmA.id, g.gateway.id);
      [...spies, ...con].forEach((s) => s.mockRestore());
      const all = lines.join('\n');
      expect(all).not.toContain(g.key);
      expect(all).not.toContain(rot.key);
      expect(all).not.toContain(hashToken(g.key));
    });

    it('rotate: the new key works, the old one stops at once; revoke stops the new one; history stays', async () => {
      const g = await gateways.create(farmA.id, { name: 'rot' });
      expect((await lora(CODE_A, { seq: 1, bootId: 1 }, g.key)).status).toBe(200);
      const rot = await gateways.rotateKey(farmA.id, g.gateway.id);
      expect(rot.key).not.toBe(g.key);
      expect(rot.gateway.keyPrefix).toBe(rot.key.slice(0, 8));
      expect((await lora(CODE_A, { seq: 2, bootId: 1 }, g.key)).status).toBe(400);
      expect((await lora(CODE_A, { seq: 2, bootId: 1 }, rot.key)).status).toBe(200);
      await gateways.revoke(farmA.id, g.gateway.id);
      await gateways.revoke(farmA.id, g.gateway.id); // idempotent
      expect((await lora(CODE_A, { seq: 3, bootId: 1 }, rot.key)).status).toBe(400);
      expect((await gateways.get(farmA.id, g.gateway.id)).status).toBe('REVOKED');
      await expect(gateways.rotateKey(farmA.id, g.gateway.id)).rejects.toThrow();
      expect(rows().some((t) => t.gatewayId === g.gateway.id)).toBe(true);
    });

    it('cross-farm management is a 404: farm B cannot read, change, rotate or revoke a base of farm A', async () => {
      await expect(gateways.get(farmB.id, gwA.id)).rejects.toThrow(/не найдена/);
      await expect(gateways.update(farmB.id, gwA.id, { name: 'x' })).rejects.toThrow(/не найдена/);
      await expect(gateways.rotateKey(farmB.id, gwA.id)).rejects.toThrow(/не найдена/);
      await expect(gateways.revoke(farmB.id, gwA.id)).rejects.toThrow(/не найдена/);
      expect((await gateways.list(farmB.id)).map((g) => g.id)).not.toContain(gwA.id);
      expect((await lora(CODE_A, { seq: 1, bootId: 1 }, keyA)).status).toBe(200);
    });
  });

  it('only the owner creates, changes, rotates, revokes bases and opts a collar in to autonomous signals', () => {
    const roles = (c: any, m: string) => Reflect.getMetadata(FARM_ROLES_KEY, c.prototype[m]);
    for (const m of ['create', 'update', 'rotate', 'revoke']) expect(roles(GatewaysController, m)).toEqual(['OWNER']);
    for (const m of ['list', 'get']) expect(roles(GatewaysController, m)).toBeUndefined(); // any member reads
    expect(roles(DevicesController, 'setAutonomousSignals')).toEqual(['OWNER']);
  });

  // ------------------------------------------------------------------ geofence revision
  it('editing a polygon through the geofence service bumps Geofence.revision', async () => {
    const svc = new GeofenceService(prisma as any);
    await svc.updateGeofence('u1', farmA.id, fenceA.id, { polygon: SQUARE_B as any });
    expect(prisma.tables.geofence.find((g) => g.id === fenceA.id).revision).toBe(2);
    await svc.updateGeofence('u1', farmA.id, fenceA.id, { name: 'renamed' } as any);
    expect(prisma.tables.geofence.find((g) => g.id === fenceA.id).revision).toBe(2);
  });
});
