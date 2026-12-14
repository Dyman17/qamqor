import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { configureApp } from '../src/bootstrap';
import { loadAppConfig } from '../src/config/config';
import { PrismaService } from '../src/prisma/prisma.service';
import { RateLimitGuard, RateLimiterService } from '../src/common/rate-limit';
import { DeviceAuthGuard } from '../src/devices/device-auth.guard';
import { GatewayAuthGuard, GatewayHeartbeatAuthGuard, GatewayRequiredGuard } from '../src/gateways/gateway-auth';
import { GatewaysService } from '../src/gateways/gateways.service';
import { GatewayLinkService } from '../src/gateways/gateway-link.service';
import { GatewayHeartbeatController, GatewayHeartbeatRateGuard } from '../src/gateways/gateway-heartbeat.controller';
import { GatewayConfigController } from '../src/gateways/gateway-config.controller';
import { DeviceGeofenceController } from '../src/collar-config/device-geofence.controller';
import { TelemetryController } from '../src/telemetry/telemetry.controller';
import { TelemetryService } from '../src/telemetry/telemetry.service';
import { LiveViewersService } from '../src/telemetry/live-viewers.service';
import { GeofenceService } from '../src/geofences/geofence.service';
import { AlertsService } from '../src/alerts/alerts.service';
import { SignalsService } from '../src/signals/signals.service';
import { CollarConfigService } from '../src/collar-config/collar-config.service';
import { CFG_REJECT_RETRY_MS } from '../src/collar-config/config-rejection';
import { DeviceCommandsService, toCommandView } from '../src/devices/device-commands.service';
import { DevicesService } from '../src/devices/devices.service';
import { FakePrisma } from './helpers/fake-prisma';

const SQUARE = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.165, 43.645], [51.165, 43.655], [51.15, 43.655], [51.15, 43.645]]] };
const SQUARE2 = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.17, 43.645], [51.17, 43.655], [51.15, 43.655], [51.15, 43.645]]] };
const INSIDE = { latitude: 43.65, longitude: 51.157 };
const CODE = '11111111';
const OTHER = '22222222';

describe('collar refusals reach the server and the farmer (CMD_ACK status != 0, CONFIG_ACK status 1-4; branch lora-safety)', () => {
  let app: NestExpressApplication;
  let base: string;
  const prisma = new FakePrisma();
  const env: Record<string, string> = {};
  let config: ConfigService;
  let limiter: RateLimiterService;
  let commands: DeviceCommandsService;
  let link: GatewayLinkService;
  let farm: any, animal: any, fence: any, key: string, principal: any;
  let n = 0;

  async function seed() {
    for (const t of Object.keys(prisma.tables)) prisma.tables[t] = [];
    n = 0;
    farm = await prisma.farm.create({ data: { name: 'A', ownerId: 'u1' } });
    fence = await prisma.geofence.create({ data: { farmId: farm.id, name: 'pen', polygonJson: SQUARE } });
    animal = await prisma.animal.create({ data: { farmId: farm.id, name: 'Mira', tagNumber: 'A-1', species: 'CATTLE', activeGeofenceId: fence.id } });
    await prisma.device.create({ data: { deviceId: `QAM-${CODE}`, code: CODE, secretHash: 'x1', farmId: farm.id, animalId: animal.id, status: 'ONLINE', lastTransport: 'LORA', lastHeartbeatAt: new Date(Date.now() - 60_000) } });
    const farm2 = await prisma.farm.create({ data: { name: 'B', ownerId: 'u2' } });
    await prisma.device.create({ data: { deviceId: `QAM-${OTHER}`, code: OTHER, secretHash: 'x2', farmId: farm2.id, status: 'ONLINE', lastTransport: 'LORA' } });
    const created = await new GatewaysService(prisma as any).create(farm.id, { name: 'base' });
    key = created.key;
    const g = prisma.tables.gateway[0];
    principal = { id: g.id, farmId: farm.id, name: g.name, minIntervalSec: 60 };
  }

  beforeAll(async () => {
    env.TELEMETRY_STORE_MIN_SEC = '0';
    config = { get: (k: string, d?: any) => env[k] ?? d } as any;
    const alerts = new AlertsService(prisma as any);
    const signals = new SignalsService(prisma as any, alerts);
    const collar = new CollarConfigService(prisma as any, config);
    const live = new LiveViewersService();
    commands = new DeviceCommandsService(prisma as any);
    const telemetry = new TelemetryService(prisma as any, new GeofenceService(prisma as any), alerts, config, signals, live, collar, commands);
    link = new GatewayLinkService(prisma as any, config, alerts, collar, live, commands);
    @Module({
      controllers: [TelemetryController, GatewayConfigController, GatewayHeartbeatController, DeviceGeofenceController],
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: config },
        { provide: TelemetryService, useValue: telemetry },
        { provide: CollarConfigService, useValue: collar },
        { provide: GatewayLinkService, useValue: link },
        RateLimiterService, RateLimitGuard, DeviceAuthGuard, GatewayAuthGuard, GatewayRequiredGuard, GatewayHeartbeatAuthGuard, GatewayHeartbeatRateGuard,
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
  beforeEach(async () => { limiter.limiter.reset(); await seed(); });

  const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();
  const post = async (url: string, body: any, auth: string | null = key) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (auth) headers.authorization = `Bearer ${auth}`;
    const r = await fetch(`${base}${url}`, { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  const lora = (over: any = {}, code = CODE) => {
    n++;
    return post('/api/v1/device/telemetry', { code, transport: 'LORA', timestamp: iso(n * 500), ...INSIDE, accuracy: 5, rssi: -95, seq: n, bootId: 1, ...over });
  };
  const hb = async (body: any = {}) => { limiter.limiter.reset(); return post('/api/v1/gateway/heartbeat', body); };
  const hbAt = (later: number) => link.heartbeat(principal, {} as any, new Date(Date.now() + later));
  const entry = (r: any, code = CODE) => r.json.cfgChanged.find((x: any) => x.code === code);
  const dev = (code = CODE) => prisma.tables.device.find((d) => d.code === code);
  const cmd = (seq: number) => prisma.tables.deviceCommand.find((c) => Number(c.seq) === seq);
  const alertsOf = () => prisma.tables.alert.filter((a) => a.type === 'CONFIG_STALE' && !String(a.dedupeKey).endsWith(':RESYNC')); // the refusals; a resync leaves its own marker row
  const resyncMarkers = () => prisma.tables.alert.filter((a) => a.type === 'CONFIG_STALE' && String(a.dedupeKey).endsWith(':RESYNC'));
  const sync = async () => (await new DevicesService(prisma as any).listDevices('u1', farm.id)).find((c: any) => c.code === CODE)!.geofenceSync as any;
  /** Config v1 issued (the base was told) but the collar has not taken it. */
  const issued = async () => { expect(entry(await hb())).toEqual({ code: CODE, cfgVersion: 1 }); };
  const make = (seconds = 600) => commands.createLora(dev(), 'SET_POLL_SECONDS', seconds, 300, 'u1');

  describe('telemetry validation (gateway-authenticated LoRa only, strict)', () => {
    const bad: Array<[string, any]> = [
      ['ackCmdStatus without ackCmd', { ackCmdStatus: 1 }],
      ['ackCmdStatus 4', { ackCmd: 1, ackCmdStatus: 4 }],
      ['ackCmdStatus -1', { ackCmd: 1, ackCmdStatus: -1 }],
      ['ackCmdStatus 1.5', { ackCmd: 1, ackCmdStatus: 1.5 }],
      ['ackCmdStatus string', { ackCmd: 1, ackCmdStatus: '1' }],
      ['ackCmdStatus null', { ackCmd: 1, ackCmdStatus: null }],
      ['ackCmd null', { ackCmd: null }],
      ['ackCfg without status', { ackCfg: 5 }],
      ['status without ackCfg', { ackCfgStatus: 1 }],
      ['ackCfg 0', { ackCfg: 0, ackCfgStatus: 1 }],
      ['ackCfg above uint32', { ackCfg: 4294967296, ackCfgStatus: 1 }],
      ['ackCfg float', { ackCfg: 1.5, ackCfgStatus: 1 }],
      ['ackCfg string', { ackCfg: '1', ackCfgStatus: 1 }],
      ['ackCfg null', { ackCfg: null, ackCfgStatus: 1 }],
      ['ackCfgStatus 5', { ackCfg: 1, ackCfgStatus: 5 }],
      ['ackCfgStatus null', { ackCfg: 1, ackCfgStatus: null }],
    ];
    it.each(bad)('%s is a 400 and nothing is written', async (_label, body) => {
      const r = await lora(body);
      expect(r.status).toBe(400);
      expect(prisma.tables.deviceCommand.length).toBe(0);
      expect(alertsOf().length).toBe(0);
    });
    it('a Wi-Fi ping (no base key) with any of the new fields is a 400', async () => {
      for (const body of [{ ackCmd: 1, ackCmdStatus: 1 }, { ackCfg: 1, ackCfgStatus: 1 }]) {
        const r = await post('/api/v1/device/telemetry', { code: CODE, timestamp: iso(), ...INSIDE, accuracy: 5, ...body }, null);
        expect(r.status).toBe(400);
      }
    });
    it('0 and 4 and the full range are accepted', async () => {
      expect((await lora({ ackCmd: 99, ackCmdStatus: 3 })).status).toBe(200);
      expect((await lora({ ackCfg: 4294967295, ackCfgStatus: 4 })).status).toBe(200);
      expect((await lora({ ackCfg: 1, ackCfgStatus: 0 })).status).toBe(200);
    });
  });

  describe('commands', () => {
    const sendOut = async () => { await make(600); await make(300); const r = await hb(); expect(r.json.pending[0].cmdSeq).toBe(1); };

    it.each([[1, 'INVALID_ARGUMENT'], [2, 'UNKNOWN_COMMAND'], [3, 'EXPIRED']])('status %i on a SENT command: terminal REJECTED (%s), ackedAt set, executedAt null, cadence untouched', async (status, reason) => {
      await sendOut();
      const r = await lora({ ackCmd: 1, ackCmdStatus: status });
      expect(r.status).toBe(200);
      expect(cmd(1).status).toBe('REJECTED');
      expect(cmd(1).ackedAt).toBeTruthy();
      expect(cmd(1).executedAt ?? null).toBeNull();
      expect(cmd(1).payload).toMatchObject({ requestedBy: 'u1', seconds: 600, rejectCode: status });
      expect(dev().pollSecOverride ?? null).toBeNull();
      expect(toCommandView(cmd(1))).toMatchObject({ state: 'REJECTED', rejectReason: reason, ackedAt: expect.any(String) });
    });
    it('status 0 and a bare ackCmd both mean applied', async () => {
      await sendOut();
      await lora({ ackCmd: 1, ackCmdStatus: 0 });
      expect(cmd(1).status).toBe('EXECUTED');
      expect(dev().pollSecOverride).toBe(600);
      await hb();
      await lora({ ackCmd: 2 });
      expect(cmd(2).status).toBe('EXECUTED');
      expect(dev().pollSecOverride).toBe(300);
      expect(toCommandView(cmd(1))).not.toHaveProperty('rejectReason');
    });
    it('a refusal of a late (EXPIRED but handed out) command is taken; of unsent, cancelled and terminal ones it is ignored', async () => {
      await make(600); await make(300); await make(120); await make(90);
      await commands.markSent(cmd(1), new Date());
      cmd(1).status = 'EXPIRED';
      cmd(3).status = 'CANCELLED';
      await commands.markSent(cmd(4), new Date()); cmd(4).status = 'EXECUTED'; cmd(4).executedAt = new Date();
      for (const seq of [2, 3, 4, 1]) expect((await lora({ ackCmd: seq, ackCmdStatus: 1 })).status).toBe(200);
      expect(cmd(1).status).toBe('REJECTED');
      expect(cmd(2).status).not.toBe('REJECTED'); // never handed out when its refusal came (the answer to that very packet then handed it out: SENT)
      expect(cmd(3).status).toBe('CANCELLED');
      expect(cmd(4).status).toBe('EXECUTED');
      expect(cmd(2).ackedAt ?? null).toBeNull();
    });
    it('a terminal command stays as it is: REJECTED is not turned into EXECUTED (or into another code) by a later ack', async () => {
      await sendOut();
      await lora({ ackCmd: 1, ackCmdStatus: 2 });
      const ackedAt = cmd(1).ackedAt;
      await lora({ ackCmd: 1 });
      await lora({ ackCmd: 1, ackCmdStatus: 3 });
      expect(cmd(1).status).toBe('REJECTED');
      expect(cmd(1).payload.rejectCode).toBe(2);
      expect(cmd(1).ackedAt).toBe(ackedAt);
      expect(dev().pollSecOverride ?? null).toBeNull();
    });
    it('a REJECTED command is never handed out again and does not block the next one', async () => {
      await sendOut();
      await lora({ ackCmd: 1, ackCmdStatus: 1 });
      const r = await hb();
      expect(r.json.pending.map((p: any) => p.cmdSeq)).toEqual([2]);
      const again = await hb();
      expect(again.json.pending.map((p: any) => p.cmdSeq)).toEqual([2]);
      await lora({ ackCmd: 2 });
      expect(cmd(2).status).toBe('EXECUTED');
      expect(dev().pollSecOverride).toBe(300);
    });
    it('the cadence follows the highest EXECUTED command: a refusal of the newer one keeps the older value', async () => {
      await make(600); await make(300);
      await hb();
      await lora({ ackCmd: 1 });
      await hb();
      await lora({ ackCmd: 2, ackCmdStatus: 1 });
      expect(dev().pollSecOverride).toBe(600);
    });
  });

  describe('heartbeat acks', () => {
    it('are processed before the pending commands: a refused command is not handed out again in the same answer', async () => {
      await make(600); await make(300);
      expect((await hb()).json.pending[0].cmdSeq).toBe(1);
      const r = await hb({ acks: [{ code: CODE, ackCmd: 1, ackCmdStatus: 2 }] });
      expect(r.status).toBe(200);
      expect(cmd(1).status).toBe('REJECTED');
      expect(r.json.pending.map((p: any) => p.cmdSeq)).toEqual([2]);
    });
    it('an applied command in an entry settles before pending is selected', async () => {
      await make(600); await make(300);
      await hb();
      const r = await hb({ acks: [{ code: CODE, ackCmd: 1 }] });
      expect(cmd(1).status).toBe('EXECUTED');
      expect(dev().pollSecOverride).toBe(600);
      expect(r.json.pending.map((p: any) => p.cmdSeq)).toEqual([2]);
    });
    it('codes of another farm and unknown codes are dropped silently; the answer is the same', async () => {
      await make(600);
      await hb();
      const r = await hb({ acks: [{ code: OTHER, ackCmd: 1, ackCmdStatus: 1 }, { code: '99999999', ackCfg: 1, ackCfgStatus: 1 }] });
      expect(r.status).toBe(200);
      expect(cmd(1).status).toBe('SENT');
      expect(alertsOf().length).toBe(0);
    });
    it.each([
      ['more than 100 entries', { acks: Array.from({ length: 101 }, () => ({ code: CODE })) }],
      ['an unknown field in an entry', { acks: [{ code: CODE, ackCmd: 1, nope: 1 }] }],
      ['a bad code', { acks: [{ code: 'abc', ackCmd: 1 }] }],
      ['ackCmdStatus without ackCmd', { acks: [{ code: CODE, ackCmdStatus: 1 }] }],
      ['an incomplete config pair', { acks: [{ code: CODE, ackCfg: 1 }] }],
      ['null status', { acks: [{ code: CODE, ackCmd: 1, ackCmdStatus: null }] }],
      ['a command and a config in one entry', { acks: [{ code: CODE, ackCmd: 1, ackCfg: 1, ackCfgStatus: 1 }] }],
      ['acks that is not an array', { acks: {} }],
    ])('%s is a 400', async (_l, body) => {
      expect((await hb(body)).status).toBe(400);
    });
    it('exactly 100 entries are fine', async () => {
      expect((await hb({ acks: Array.from({ length: 100 }, () => ({ code: CODE })) })).status).toBe(200);
    });
    it('a config entry confirms the applied version only forward and only up to the issued one', async () => {
      await issued();
      await hb({ acks: [{ code: CODE, cfgVersion: 5, bootId: 3 }] }); // never issued
      expect(dev().cfgAckVersion ?? null).toBeNull();
      await hb({ acks: [{ code: CODE, ackCfg: 1, ackCfgStatus: 0 }] }); // no boot id: the age of the frame is unknown, it does not confirm
      await hb({ acks: [{ code: CODE, cfgVersion: 1 }] });
      expect(dev().cfgAckVersion ?? null).toBeNull();
      await hb({ acks: [{ code: CODE, ackCfg: 1, ackCfgStatus: 0, bootId: 3 }] });
      expect(Number(dev().cfgAckVersion)).toBe(1);
      expect(entry(await hb())).toBeUndefined();
      prisma.tables.animal.find((a) => a.id === animal.id).activeGeofenceId = (await prisma.geofence.create({ data: { farmId: farm.id, name: 'p2', polygonJson: SQUARE2 } })).id;
      await hb(); // v2 issued
      await hb({ acks: [{ code: CODE, cfgVersion: 2, bootId: 3 }] });
      expect(Number(dev().cfgAckVersion)).toBe(2);
      await hb({ acks: [{ code: CODE, cfgVersion: 1, bootId: 3 }] }); // an older report never moves the confirmed version back
      expect(Number(dev().cfgAckVersion)).toBe(2);
      expect(dev().lastSeq ?? null).toBeNull(); // no sample id is invented
      expect(dev().lastBootId ?? null).toBeNull();
    });
    it('a config refusal in an entry is recorded like one from telemetry', async () => {
      await issued();
      await hb({ acks: [{ code: CODE, ackCfg: 1, ackCfgStatus: 3, bootId: 7, txSeq: 12 }] });
      expect(alertsOf().length).toBe(1);
      expect(await sync()).toMatchObject({ rejection: { version: 1, reason: 'GEOMETRY', at: expect.any(String) } });
    });
  });

  describe('config refusals', () => {
    it.each([[1, 'CRC'], [2, 'LENGTH'], [3, 'GEOMETRY'], [4, 'VERSION']])('status %i for the current issued version: CONFIG_STALE at once, confirmed version kept, geofenceSync.rejection %s', async (status, reason) => {
      await issued();
      const r = await lora({ ackCfg: 1, ackCfgStatus: status });
      expect(r.status).toBe(200);
      expect(dev().cfgAckVersion ?? null).toBeNull();
      expect(alertsOf()).toHaveLength(1);
      expect(alertsOf()[0]).toMatchObject({ type: 'CONFIG_STALE', status: 'ACTIVE', deviceId: `QAM-${CODE}`, dedupeKey: `CONFIG_STALE:QAM-${CODE}:1:${reason}` });
      expect(alertsOf()[0].message).toContain('Ошейник отклонил новый загон. Возможно, действует прежняя граница.');
      expect(await sync()).toMatchObject({ state: 'PENDING', configVersion: 1, appliedVersion: null, rejection: { version: 1, reason, at: expect.any(String) } });
    });
    it('the previous confirmed version stays when the next one is refused', async () => {
      await issued();
      await lora({ cfgVersion: 1 });
      prisma.tables.animal.find((a) => a.id === animal.id).activeGeofenceId = (await prisma.geofence.create({ data: { farmId: farm.id, name: 'p2', polygonJson: SQUARE2 } })).id;
      expect(entry(await hb())).toEqual({ code: CODE, cfgVersion: 2 });
      await lora({ cfgVersion: 1, ackCfg: 2, ackCfgStatus: 1 });
      expect(Number(dev().cfgAckVersion)).toBe(1);
      expect(await sync()).toMatchObject({ appliedVersion: 1, rejection: { version: 2, reason: 'CRC' } });
    });
    it('the rejection of a removal says so', async () => {
      await issued();
      await lora({ cfgVersion: 1 });
      prisma.tables.animal.find((a) => a.id === animal.id).activeGeofenceId = null;
      expect(entry(await hb())).toEqual({ code: CODE, cfgVersion: 2, clear: true });
      await lora({ cfgVersion: 1, ackCfg: 2, ackCfgStatus: 4 });
      expect(alertsOf()[0].message).toContain('Ошейник отклонил снятие загона. Старая граница может оставаться активной.');
      expect(await sync()).toMatchObject({ removal: 'PENDING', rejection: { version: 2 } });
    });
    it('a refusal of any other version is ignored (older, never issued)', async () => {
      await issued();
      await lora({ ackCfg: 7, ackCfgStatus: 1 });
      await lora({ ackCfg: 4294967295, ackCfgStatus: 3 });
      expect(alertsOf()).toHaveLength(0);
      expect((await sync()).rejection).toBeNull();
    });
    it('is stored independent of the alert: acknowledged, resolved or closed by the farmer, the rejection stays', async () => {
      await issued();
      await lora({ ackCfg: 1, ackCfgStatus: 3 });
      for (const status of ['ACKNOWLEDGED', 'RESOLVED']) {
        alertsOf()[0].status = status;
        expect((await sync()).rejection).toMatchObject({ version: 1, reason: 'GEOMETRY' });
      }
    });
    it('the alert dedupes per version and reason; another reason or version alerts again', async () => {
      await issued();
      await lora({ ackCfg: 1, ackCfgStatus: 1 });
      await lora({ ackCfg: 1, ackCfgStatus: 1 });
      expect(alertsOf()).toHaveLength(1);
      await lora({ ackCfg: 1, ackCfgStatus: 2 });
      expect(alertsOf()).toHaveLength(2);
      prisma.tables.animal.find((a) => a.id === animal.id).activeGeofenceId = (await prisma.geofence.create({ data: { farmId: farm.id, name: 'p2', polygonJson: SQUARE2 } })).id;
      await hb();
      await lora({ ackCfg: 2, ackCfgStatus: 1 });
      expect(alertsOf()).toHaveLength(3);
      expect(await sync()).toMatchObject({ rejection: { version: 2, reason: 'CRC' } });
    });
    it('a newer issued version clears it; a late refusal of the old one is ignored', async () => {
      await issued();
      await lora({ ackCfg: 1, ackCfgStatus: 3 });
      prisma.tables.animal.find((a) => a.id === animal.id).activeGeofenceId = (await prisma.geofence.create({ data: { farmId: farm.id, name: 'p2', polygonJson: SQUARE2 } })).id;
      expect(entry(await hb())).toEqual({ code: CODE, cfgVersion: 2 });
      expect((await sync()).rejection).toBeNull();
      await lora({ ackCfg: 1, ackCfgStatus: 3 });
      expect(alertsOf()).toHaveLength(1);
      expect((await sync()).rejection).toBeNull();
    });
    it('a successful confirmation clears it and closes the alert; a late refusal after the apply is ignored', async () => {
      await issued();
      await lora({ ackCfg: 1, ackCfgStatus: 3 });
      await lora({ cfgVersion: 1 });
      expect(alertsOf()[0].status).toBe('RESOLVED');
      expect((await sync()).rejection).toBeNull();
      expect(await sync()).toMatchObject({ state: 'SYNCED' });
      await lora({ ackCfg: 1, ackCfgStatus: 3 });
      expect(alertsOf()).toHaveLength(1);
      expect(alertsOf()[0].status).toBe('RESOLVED');
    });
    it('ackCfg with status 0 confirms the version when the packet carries no cfgVersion', async () => {
      await issued();
      await lora({ ackCfg: 1, ackCfgStatus: 0 });
      expect(Number(dev().cfgAckVersion)).toBe(1);
    });
    it('a packet that is not newer than the last accepted one (bootId, seq) does not record a refusal', async () => {
      await issued();
      await post('/api/v1/device/telemetry', { code: CODE, transport: 'LORA', timestamp: iso(), ...INSIDE, accuracy: 5, seq: 50, bootId: 1 });
      await post('/api/v1/device/telemetry', { code: CODE, transport: 'LORA', timestamp: iso(1000), ...INSIDE, accuracy: 5, seq: 40, bootId: 1, ackCfg: 1, ackCfgStatus: 1 });
      expect(alertsOf()).toHaveLength(0);
    });
    it('a refusal does not trip the plain CONFIG_STALE twice for the same collar', async () => {
      await issued();
      dev().cfgVersionAt = new Date(Date.now() - 3 * 3600_000);
      await lora({ ackCfg: 1, ackCfgStatus: 3, cfgVersion: 0 });
      expect(alertsOf()).toHaveLength(1);
    });
  });

  describe('what the base is told', () => {
    it('a rejected version is left out of cfgChanged', async () => {
      await issued();
      await lora({ ackCfg: 1, ackCfgStatus: 3 });
      expect(entry(await hb())).toBeUndefined();
      expect(entry(await hb())).toBeUndefined();
      expect(Number(dev().cfgVersion)).toBe(1);
    });
    it('GEOMETRY and VERSION are never retried; CRC and LENGTH only after the cooldown', async () => {
      const cd = CFG_REJECT_RETRY_MS;
      for (const [status, retry] of [[3, false], [4, false], [1, true], [2, true]] as const) {
        await seed();
        await issued();
        await lora({ ackCfg: 1, ackCfgStatus: status });
        expect((await hbAt(cd - 60_000)).cfgChanged).toEqual([]);
        const later = await hbAt(cd + 60_000);
        expect(later.cfgChanged.length).toBe(retry ? 1 : 0);
        if (retry) {
          expect(later.cfgChanged[0]).toEqual({ code: CODE, cfgVersion: 1 });
          // offered once; the next heartbeat inside the new cooldown does not repeat it
          expect((await hbAt(cd + 120_000)).cfgChanged).toEqual([]);
        }
      }
    });
    it('a new version is announced at once', async () => {
      await issued();
      await lora({ ackCfg: 1, ackCfgStatus: 3 });
      prisma.tables.animal.find((a) => a.id === animal.id).activeGeofenceId = (await prisma.geofence.create({ data: { farmId: farm.id, name: 'p2', polygonJson: SQUARE2 } })).id;
      expect(entry(await hb())).toEqual({ code: CODE, cfgVersion: 2 });
    });
  });

  describe('REJECTED_VERSION: the collar holds a higher version than the server issued', () => {
    it('the issued version moves above the reported one, the stuck rejection disappears', async () => {
      await issued();
      await lora({ ackCfg: 1, ackCfgStatus: 4, cfgVersion: 5 });
      expect(Number(dev().cfgVersion)).toBe(5);
      expect(alertsOf()).toHaveLength(0);
      expect(resyncMarkers()).toHaveLength(1);
      const r = await hb();
      expect(entry(r)).toEqual({ code: CODE, cfgVersion: 6 });
      expect((await sync()).rejection).toBeNull();
      await lora({ cfgVersion: 6 });
      expect(entry(await hb())).toBeUndefined();
    });
    it('also through a heartbeat entry', async () => {
      await issued();
      const r = await hb({ acks: [{ code: CODE, ackCfg: 1, ackCfgStatus: 4, cfgVersion: 9 }] });
      expect(alertsOf()).toHaveLength(0);
      expect(entry(r)).toEqual({ code: CODE, cfgVersion: 10 }); // settled first, so the same answer already carries the next version
      expect(Number(dev().cfgVersion)).toBe(10);
    });
    it('an implausible reported version does not move anything and stays visible as rejected', async () => {
      await issued();
      await lora({ ackCfg: 1, ackCfgStatus: 4, cfgVersion: 4294967290 });
      expect(Number(dev().cfgVersion)).toBe(1);
      expect(alertsOf()).toHaveLength(1);
      expect(await sync()).toMatchObject({ rejection: { version: 1, reason: 'VERSION' } });
      expect(entry(await hb())).toBeUndefined();
    });
    it('without a reported version it stays visible as rejected', async () => {
      await issued();
      await lora({ ackCfg: 1, ackCfgStatus: 4 });
      expect(Number(dev().cfgVersion)).toBe(1);
      expect((await sync()).rejection).toMatchObject({ reason: 'VERSION' });
    });
  });

  it('geofenceSync has rejection: null when nothing was refused', async () => {
    await issued();
    expect((await sync()).rejection).toBeNull();
  });
});
