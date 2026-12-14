import 'reflect-metadata';
import * as fs from 'fs';
import * as path from 'path';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { configureApp } from '../src/bootstrap';
import { loadAppConfig } from '../src/config/config';
import { validateEnv } from '../src/config/env.validation';
import { PrismaService } from '../src/prisma/prisma.service';
import { RateLimitGuard, RateLimiterService } from '../src/common/rate-limit';
import { DeviceAuthGuard } from '../src/devices/device-auth.guard';
import { GatewayAuthGuard, GatewayHeartbeatAuthGuard, GatewayRequiredGuard } from '../src/gateways/gateway-auth';
import { GatewaysService, toGatewayDto } from '../src/gateways/gateways.service';
import { GatewayLinkService } from '../src/gateways/gateway-link.service';
import { GatewayHeartbeatController, GatewayHeartbeatRateGuard } from '../src/gateways/gateway-heartbeat.controller';
import { GatewayConfigController } from '../src/gateways/gateway-config.controller';
import { TelemetryController } from '../src/telemetry/telemetry.controller';
import { TelemetryService } from '../src/telemetry/telemetry.service';
import { LiveViewersService } from '../src/telemetry/live-viewers.service';
import { GeofenceService } from '../src/geofences/geofence.service';
import { AlertsService } from '../src/alerts/alerts.service';
import { SignalsService } from '../src/signals/signals.service';
import { CollarConfigService } from '../src/collar-config/collar-config.service';
import { DevicesService } from '../src/devices/devices.service';
import { OfflineWatcherService } from '../src/devices/offline-watcher.service';
import { DeviceCommandsService } from '../src/devices/device-commands.service';
import { FakePrisma } from './helpers/fake-prisma';

const SQUARE = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.165, 43.645], [51.165, 43.655], [51.15, 43.655], [51.15, 43.645]]] };
const INSIDE = { latitude: 43.65, longitude: 51.157 };
const OUTSIDE = { latitude: 43.6552, longitude: 51.157 };
const CODE_A = '11111111';
const CODE_B = '22222222';
const CODE_FREE = '33333333';
const MIN = 60_000;

describe('hardware-v1 phase 3: heartbeat, commands, intervals, alerts (branch hardware-v1)', () => {
  let app: NestExpressApplication;
  let base: string;
  const prisma = new FakePrisma();
  const env: Record<string, string> = {};
  let config: ConfigService;
  let alerts: AlertsService;
  let live: LiveViewersService;
  let watcher: OfflineWatcherService;
  let devices: DevicesService;
  let gateways: GatewaysService;
  let limiter: RateLimiterService;
  let farmA: any, farmB: any, animalA: any;
  let keyA: string, keyB: string, gwA: any, gwB: any;
  let n = 0;
  const boot = 1;

  async function seed() {
    for (const t of Object.keys(prisma.tables)) prisma.tables[t] = [];
    n = 0;
    farmA = await prisma.farm.create({ data: { name: 'A', ownerId: 'u1' } });
    farmB = await prisma.farm.create({ data: { name: 'B', ownerId: 'u2' } });
    const fenceA = await prisma.geofence.create({ data: { farmId: farmA.id, name: 'pen A', polygonJson: SQUARE } });
    animalA = await prisma.animal.create({ data: { farmId: farmA.id, name: 'Mira', tagNumber: 'A-1', species: 'CATTLE', activeGeofenceId: fenceA.id } });
    const animalB = await prisma.animal.create({ data: { farmId: farmB.id, name: 'Bora', tagNumber: 'B-1', species: 'SHEEP' } });
    await prisma.device.create({ data: { deviceId: `QAM-${CODE_A}`, code: CODE_A, secretHash: 'x1', farmId: farmA.id, animalId: animalA.id, status: 'ONLINE', lastHeartbeatAt: new Date(Date.now() - 60_000) } });
    await prisma.device.create({ data: { deviceId: `QAM-${CODE_B}`, code: CODE_B, secretHash: 'x2', farmId: farmB.id, animalId: animalB.id } });
    await prisma.device.create({ data: { deviceId: `QAM-${CODE_FREE}`, code: CODE_FREE, secretHash: 'x3' } });
    const a = await gateways.create(farmA.id, { name: 'base A' });
    const b = await gateways.create(farmB.id, { name: 'base B' });
    keyA = a.key; keyB = b.key; gwA = a.gateway; gwB = b.gateway;
  }

  beforeAll(async () => {
    env.TELEMETRY_STORE_MIN_SEC = '0';
    config = { get: (k: string, d?: any) => env[k] ?? d } as any;
    gateways = new GatewaysService(prisma as any);
    alerts = new AlertsService(prisma as any);
    const signals = new SignalsService(prisma as any, alerts);
    const collar = new CollarConfigService(prisma as any, config);
    live = new LiveViewersService();
    const commands = new DeviceCommandsService(prisma as any);
    const telemetry = new TelemetryService(prisma as any, new GeofenceService(prisma as any), alerts, config, signals, live, collar, commands);
    const link = new GatewayLinkService(prisma as any, config, alerts, collar, live, commands);
    watcher = new OfflineWatcherService(prisma as any, alerts);
    devices = new DevicesService(prisma as any);

    @Module({
      controllers: [TelemetryController, GatewayConfigController, GatewayHeartbeatController],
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
  beforeEach(async () => {
    limiter.limiter.reset();
    live.now = Date.now;
    for (const k of Object.keys(env)) if (k !== 'TELEMETRY_STORE_MIN_SEC') delete env[k];
    await seed();
  });

  const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();
  const post = async (url: string, body: any, key?: string) => {
    const r = await fetch(`${base}${url}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify(body),
    });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  /** A LoRa packet through a base; every call is a new (bootId, seq) with an increasing timestamp. */
  const lora = (code: string, over: any = {}, key?: string) => {
    n++;
    return post('/api/v1/device/telemetry', { code, transport: 'LORA', timestamp: iso(n * 500), ...INSIDE, accuracy: 5, rssi: -95, seq: n, bootId: boot, ...over }, key ?? keyA);
  };
  const hb = (body: any = {}, key?: string) => post('/api/v1/gateway/heartbeat', body, key ?? keyA);
  const dev = (code = CODE_A) => prisma.tables.device.find((d) => d.code === code);
  const cmds = (code = CODE_A) => prisma.tables.deviceCommand.filter((c) => c.deviceId === `QAM-${code}`);
  const alertsOf = (type: string) => prisma.tables.alert.filter((a) => a.type === type);
  const gwRow = (id = gwA.id) => prisma.tables.gateway.find((g) => g.id === id);
  const poll = (seconds: number) => devices.queueCommand('u', farmA.id, `QAM-${CODE_A}`, { type: 'SET_POLL_SECONDS', seconds });

  // ------------------------------------------------------------------ heartbeat
  describe('POST /gateway/heartbeat', () => {
    it('needs a base key; a malformed body, an unknown field and oversize arrays are 400', async () => {
      expect((await hb({}, 'qgw_' + 'x'.repeat(43))).status).toBe(401);
      expect((await post('/api/v1/gateway/heartbeat', {})).status).toBe(401);
      expect((await hb({ extra: 1 })).status).toBe(400);
      expect((await hb({ backhaul: 'SATELLITE' })).status).toBe(400);
      expect((await hb({ queueDepth: -1 })).status).toBe(400);
      expect((await hb({ heard: [{ code: '1234', rssi: -90 }] })).status).toBe(400);
      expect((await hb({ heard: [{ code: CODE_A, rssi: -90, secret: 'x' }] })).status).toBe(400);
      expect((await hb({ unknownHeard: ['abc'] })).status).toBe(400);
      limiter.limiter.reset(); // the 429 of 6 per minute is tested below
      expect((await hb({ unknownHeard: Array.from({ length: 51 }, (_, i) => String(10000000 + i)) })).status).toBe(400);
      expect((await hb({ heard: Array.from({ length: 51 }, () => ({ code: CODE_A })) })).status).toBe(400);
      expect(gwRow().lastHeartbeatAt).toBeNull(); // nothing was accepted
    });

    it('stores the link state; the DTO shows NEVER_SEEN -> ONLINE -> OFFLINE and the heard collars of this farm', async () => {
      expect((await gateways.get(farmA.id, gwA.id)).linkStatus).toBe('NEVER_SEEN');
      const r = await hb({ firmwareVersion: '1.2.3', backhaul: 'CELL', backhaulRssi: -81, uptimeSec: 3600, queueDepth: 4, clockSkewMs: -250, heard: [{ code: CODE_A, rssi: -97, snr: 3.5, ageSec: 20 }] });
      expect(r.status).toBe(200);
      expect(r.json).toMatchObject({ heartbeatIntervalSec: 30, pending: [], cfgChanged: [expect.objectContaining({ code: CODE_A })], nextIntervals: [{ code: CODE_A, sec: 300 }] });
      expect(typeof r.json.serverTime).toBe('string');
      const dto = await gateways.get(farmA.id, gwA.id);
      expect(dto).toMatchObject({ linkStatus: 'ONLINE', status: 'ACTIVE', backhaul: 'CELL', backhaulRssi: -81, queueDepth: 4, uptimeSec: 3600, firmwareVersion: '1.2.3', minIntervalSec: 60 });
      expect(dto.collarsHeard).toEqual([expect.objectContaining({ deviceId: `QAM-${CODE_A}`, animalName: 'Mira', rssi: -97, snr: 3.5 })]);
      expect(JSON.stringify(dto)).not.toMatch(/keyHash|qgw_[A-Za-z0-9_-]{20}/);
      expect(toGatewayDto(gwRow(), Date.now() + 89_000).linkStatus).toBe('ONLINE');
      expect(toGatewayDto(gwRow(), Date.now() + 91_000).linkStatus).toBe('OFFLINE');
    });

    it('6 per minute per key, then 429; another key is not affected', async () => {
      for (let i = 0; i < 6; i++) expect((await hb({})).status).toBe(200);
      const r = await hb({});
      expect(r.status).toBe(429);
      expect(r.json.code).toBe('RATE_LIMITED');
      expect((await hb({}, keyB)).status).toBe(200);
    });

    it('the heartbeat has its OWN rate bucket: a base draining its packet queue at the 300/min limit still gets its heartbeats through', async () => {
      await lora(CODE_A); // the packet path works
      for (let i = 0; i < 300; i++) limiter.limiter.consume(`gateway:${gwA.id}`, 300, 60_000); // the shared per-key packet bucket is empty
      const packet = await lora(CODE_A);
      expect(packet.status).toBe(429); // packets are limited as before
      const beat = await hb({});
      expect(beat.status).toBe(200); // ... but the heartbeat is not (it used to draw from the same bucket and fail with 429)
      expect(gwRow().lastHeartbeatAt).toBeInstanceOf(Date);
      // the other direction: the heartbeats (6/min) do not eat the packet bucket either
      limiter.limiter.reset();
      for (let i = 0; i < 6; i++) expect((await hb({})).status).toBe(200);
      expect((await hb({})).status).toBe(429);
      expect((await lora(CODE_A)).status).toBe(200);
    });

    it('unknownHeard: codes only, capped, expiring; a claimed foreign code leaks nothing; an own code is not "unknown"', async () => {
      const a = await hb({ unknownHeard: [CODE_B, CODE_FREE, '55555555', CODE_A], heard: [{ code: CODE_B, rssi: -90 }, { code: CODE_A, rssi: -90 }] });
      expect(a.status).toBe(200);
      let dto = await gateways.get(farmA.id, gwA.id);
      expect(dto.unknownHeard.map((u) => u.code).sort()).toEqual([CODE_B, CODE_FREE, '55555555'].sort());
      expect(dto.unknownHeard.every((u) => Object.keys(u).sort().join() === 'code,lastHeardAt')).toBe(true);
      expect(dto.collarsHeard.map((c) => c.code)).toEqual([CODE_A]); // the foreign code is never resolved to a collar
      expect(JSON.stringify(dto)).not.toMatch(/Bora|QAM-22222222/);
      // the answer to the base is the same whether the unknown code is claimed elsewhere or free
      const withForeign = await hb({ unknownHeard: [CODE_B] });
      const withFree = await hb({ unknownHeard: [CODE_FREE] });
      const strip = (j: any) => JSON.stringify({ ...j, serverTime: 0 });
      expect(strip(withForeign.json)).toEqual(strip(withFree.json));
      // cap 50 and expiry
      await hb({ unknownHeard: Array.from({ length: 50 }, (_, i) => String(70000000 + i)) });
      await hb({ unknownHeard: Array.from({ length: 50 }, (_, i) => String(80000000 + i)) });
      dto = await gateways.get(farmA.id, gwA.id);
      expect(dto.unknownHeard).toHaveLength(50);
      for (const u of gwRow().unknownHeard) u.lastHeardAt = new Date(Date.now() - 2 * 3600_000).toISOString();
      expect((await gateways.get(farmA.id, gwA.id)).unknownHeard).toEqual([]);
      expect(toGatewayDto(gwRow(), Date.now(), new Map(), (k) => (k === 'GATEWAY_UNKNOWN_HEARD_TTL_SEC' ? '86400' : undefined)).unknownHeard).toHaveLength(50);
    });

    it('farm B cannot see or move farm A (heard codes of farm A reported by base B are ignored)', async () => {
      await hb({ heard: [{ code: CODE_A, rssi: -80 }] }, keyB);
      expect(gwRow(gwB.id).heard).toEqual([]);
      expect((await gateways.get(farmB.id, gwB.id)).collarsHeard).toEqual([]);
    });
  });

  // ------------------------------------------------------------------ commands
  describe('radio commands', () => {
    it('LoRa collar: test sound / vibration is a clear 409, no command is created; Wi-Fi stays as it was', async () => {
      await lora(CODE_A);
      expect(dev().lastTransport).toBe('LORA');
      await expect(devices.queueTestSignal('u', farmA.id, `QAM-${CODE_A}`, { signal: 'SOUND' })).rejects.toMatchObject({ status: 409, response: { code: 'LORA_TEST_NOT_SUPPORTED' } });
      await expect(devices.queueTestSignal('u', farmA.id, `QAM-${CODE_A}`, { signal: 'VIBRATION' })).rejects.toMatchObject({ status: 409 });
      expect(cmds()).toHaveLength(0);
      dev().lastTransport = null; // a Wi-Fi collar
      const ok = await devices.queueTestSignal('u', farmA.id, `QAM-${CODE_A}`, { signal: 'SOUND' });
      expect(ok).toMatchObject({ state: 'QUEUED', transport: 'WIFI', ttlSec: null });
      expect(cmds()[0]).toMatchObject({ command: 'TEST_SOUND', status: 'PENDING', seq: null });
    });

    it('SET_POLL: QUEUED with seq 1, 2 ...; only a LoRa collar, >= max(60, base minimum); a foreign farm is 404', async () => {
      await expect(poll(600)).rejects.toMatchObject({ status: 409, response: { code: 'COMMAND_REQUIRES_LORA' } });
      await lora(CODE_A);
      await expect(poll(30)).rejects.toMatchObject({ status: 400, response: { code: 'POLL_BELOW_MINIMUM', minSeconds: 60 } });
      const c1 = await poll(600);
      const c2 = await poll(120);
      expect([c1.seq, c2.seq]).toEqual([1, 2]);
      expect(c1).toMatchObject({ state: 'QUEUED', transport: 'LORA', ttlSec: 900 });
      expect(typeof c1.expectedDeliveryBy).toBe('string');
      await expect(devices.queueCommand('u', farmB.id, `QAM-${CODE_A}`, { type: 'SET_POLL_SECONDS', seconds: 600 })).rejects.toMatchObject({ status: 404 });
      gwRow().minIntervalSec = 240;
      await expect(poll(120)).rejects.toMatchObject({ status: 400 });
      const view = await devices.getCommand(farmA.id, `QAM-${CODE_A}`, c1.commandId);
      expect(view).toMatchObject({ commandId: c1.commandId, type: 'SET_POLL_SECONDS', state: 'QUEUED', transport: 'LORA', seq: 1, argument: 600, sentAt: null, ackedAt: null });
      await expect(devices.getCommand(farmB.id, `QAM-${CODE_A}`, c1.commandId)).rejects.toMatchObject({ status: 404 });
      await expect(devices.getCommand(farmA.id, `QAM-${CODE_A}`, 'no-such-id')).rejects.toMatchObject({ status: 404 });
    });

    it('heartbeat hands out the OLDEST command (SENT) again and again until the collar acks; only ackCmd makes it EXECUTED', async () => {
      await lora(CODE_A);
      const c1 = await poll(600);
      const c2 = await poll(120);
      const h1 = await hb({});
      expect(h1.json.pending).toEqual([expect.objectContaining({ code: CODE_A, cmdSeq: 1, commandId: c1.commandId, type: 'SET_POLL_SECONDS', argument: 600 })]);
      expect(cmds().map((c) => c.status)).toEqual(['SENT', 'PENDING']);
      const sentAt = cmds()[0].sentAt;
      expect((await hb({})).json.pending[0].cmdSeq).toBe(1);
      expect(cmds()[0].sentAt).toBe(sentAt); // the first hand-over time is kept
      // the ping reply carries it as well, and a ping without ackCmd never executes it
      for (let i = 0; i < 3; i++) {
        const p = await lora(CODE_A);
        expect(p.json.command).toMatchObject({ id: c1.commandId, type: 'SET_POLL_SECONDS', seq: 1, argument: 600 });
      }
      expect(cmds().map((c) => c.status)).toEqual(['SENT', 'PENDING']);
      expect((await devices.getCommand(farmA.id, `QAM-${CODE_A}`, c1.commandId)).state).toBe('SENT');
      await lora(CODE_A, { ackCmd: 99 }); // a wrong ackCmd does nothing
      expect(cmds()[0].status).toBe('SENT');
      const ack = await lora(CODE_A, { ackCmd: 1 });
      expect(cmds()[0]).toMatchObject({ status: 'EXECUTED' });
      expect(cmds()[0].ackedAt).toBeInstanceOf(Date);
      expect(ack.json.command).toMatchObject({ id: c2.commandId, seq: 2 }); // the next one follows only now
      expect(dev().pollSecOverride).toBe(600);
      const view = await devices.getCommand(farmA.id, `QAM-${CODE_A}`, c1.commandId);
      expect(view).toMatchObject({ state: 'EXECUTED', seq: 1 });
      expect(view.ackedAt).not.toBeNull();
      const ackedAt = cmds()[0].ackedAt; // idempotent: the same ack again changes nothing
      await lora(CODE_A, { ackCmd: 1 });
      expect(cmds()[0].ackedAt).toBe(ackedAt);
      expect(cmds().map((c) => c.status)).toEqual(['EXECUTED', 'SENT']);
    });

    it('ackCmd needs a base key (Wi-Fi: 400), and a base of another farm cannot ack (403)', async () => {
      await lora(CODE_A);
      await poll(600);
      await hb({});
      const wifi = await post('/api/v1/device/telemetry', { code: CODE_A, timestamp: iso(60_000), ...INSIDE, accuracy: 5, ackCmd: 1 });
      expect(wifi.status).toBe(400);
      const foreign = await lora(CODE_A, { ackCmd: 1 }, keyB);
      expect(foreign.status).toBe(403);
      expect(cmds()[0].status).toBe('SENT');
    });

    it('a retransmitted packet cannot ack a second time', async () => {
      await lora(CODE_A);
      await poll(600);
      await hb({});
      const packet = { code: CODE_A, transport: 'LORA', ...INSIDE, accuracy: 5, rssi: -95, bootId: boot, seq: 500, ackCmd: 1 };
      expect((await post('/api/v1/device/telemetry', { ...packet, timestamp: iso(1000) }, keyA)).status).toBe(200);
      expect(cmds()[0].status).toBe('EXECUTED');
      cmds()[0].status = 'SENT'; // pretend it was not acked, then replay the very same packet
      await post('/api/v1/device/telemetry', { ...packet, timestamp: iso(1000) }, keyA);
      expect(cmds()[0].status).toBe('SENT');
    });

    it('an expired command is never handed out; one never handed out cannot be acked, one handed out and then expired can', async () => {
      await lora(CODE_A);
      const c1 = await poll(600);
      cmds()[0].expiresAt = new Date(Date.now() - 1000);
      expect((await hb({})).json.pending).toEqual([]);
      expect(cmds()[0].status).toBe('EXPIRED');
      expect((await lora(CODE_A)).json.command).toBeUndefined();
      await lora(CODE_A, { ackCmd: 1 });
      expect(cmds()[0].status).toBe('EXPIRED'); // never delivered: stays expired
      expect((await devices.getCommand(farmA.id, `QAM-${CODE_A}`, c1.commandId)).state).toBe('EXPIRED');
      // handed out, then the TTL passes, then the collar's ack arrives late
      const c2 = await poll(300);
      await hb({});
      expect(cmds()[1].status).toBe('SENT');
      cmds()[1].expiresAt = new Date(Date.now() - 1000);
      await devices.getCommand(farmA.id, `QAM-${CODE_A}`, c2.commandId);
      expect(cmds()[1].status).toBe('EXPIRED');
      await lora(CODE_A, { ackCmd: 2 });
      expect(cmds()[1].status).toBe('EXECUTED');
      // the watcher expires commands nobody asks about
      const c3 = await poll(300);
      cmds()[2].expiresAt = new Date(Date.now() - 1000);
      await watcher.tick(new Date());
      expect(cmds()[2].status).toBe('EXPIRED');
      expect(c3.seq).toBe(3);
    });

    it('a TEST command queued before the collar went to LoRa is not "delivered" by a LoRa ping: it expires', async () => {
      await prisma.deviceCommand.create({ data: { deviceId: `QAM-${CODE_A}`, command: 'TEST_SOUND', status: 'PENDING' } });
      const r = await lora(CODE_A);
      expect(r.json.command).toBeUndefined();
      expect(cmds()[0]).toMatchObject({ status: 'EXPIRED', deliveryCount: 0 });
    });

    it('20 concurrent SET_POLL requests get 20 different seq values', async () => {
      await lora(CODE_A);
      const rs = await Promise.all(Array.from({ length: 20 }, () => poll(300)));
      expect(new Set(rs.map((r) => r.seq)).size).toBe(20);
      expect(Math.max(...rs.map((r) => r.seq))).toBe(20);
    });
  });

  // ------------------------------------------------------------------ intervals
  describe('nextInterval by transport', () => {
    it('LoRa: normal 300 s, never below 60, the base minimum wins, a SET_POLL override sets the normal cadence', async () => {
      expect((await lora(CODE_A)).json.nextInterval).toBe(300);
      gwRow().minIntervalSec = 5; // a bad value in the row: the global 60 s floor still holds
      expect((await lora(CODE_A, { ...OUTSIDE })).json.nextInterval).toBe(60); // alert cadence, not 30, not 1
      gwRow().minIntervalSec = 420;
      expect((await lora(CODE_A, { ...OUTSIDE })).json.nextInterval).toBe(420);
      expect((await lora(CODE_A, { ...INSIDE })).json.nextInterval).toBe(420);
      gwRow().minIntervalSec = 60;
      dev().pollSecOverride = 600;
      expect((await lora(CODE_A)).json.nextInterval).toBe(600);
      env.LORA_NORMAL_PING_INTERVAL_SEC = '120';
      dev().pollSecOverride = null;
      expect((await lora(CODE_A)).json.nextInterval).toBe(120);
    });

    it('LoRa live mode is 60 s (not 1 s, not 30 s) and ends after LORA_LIVE_MAX_SEC until the map is re-opened', async () => {
      let t = Date.now();
      live.now = () => t;
      const leave = live.join(farmA.id);
      expect((await lora(CODE_A)).json.nextInterval).toBe(60);
      t += 599_000;
      expect((await lora(CODE_A)).json.nextInterval).toBe(60);
      t += 2_000; // 601 s of live
      expect((await lora(CODE_A)).json.nextInterval).toBe(300);
      expect((await lora(CODE_A)).json.nextInterval).toBe(300); // the map is still open: capped
      leave();
      t += 10 * MIN; // closed and past the linger
      live.join(farmA.id); // re-opened: a new session
      expect((await lora(CODE_A)).json.nextInterval).toBe(60);
      env.LORA_LIVE_PING_INTERVAL_SEC = '90';
      expect((await lora(CODE_A)).json.nextInterval).toBe(90);
    });

    it('Wi-Fi keeps the 1 s live mode; a cellular collar is held to CELL_MIN_PING_INTERVAL_SEC', async () => {
      live.join(farmA.id);
      const w = await post('/api/v1/device/telemetry', { code: CODE_A, timestamp: iso(), ...INSIDE, accuracy: 5 });
      expect(w.json.nextInterval).toBe(1);
      const c = await post('/api/v1/device/telemetry', { code: CODE_A, transport: 'CELL', timestamp: iso(1000), ...INSIDE, accuracy: 5 });
      expect(c.json.nextInterval).toBe(30);
    });

    it('the 5 s near-border cadence is Wi-Fi only: a cellular collar keeps its own rules, a LoRa collar never goes under 60 s', async () => {
      const YELLOW = { latitude: 43.655 - 12 / 111195, longitude: 51.157 }; // 12 m inside the north edge
      const w = await post('/api/v1/device/telemetry', { code: CODE_A, timestamp: iso(), ...YELLOW, accuracy: 5 });
      expect(w.json).toMatchObject({ zone: 'YELLOW', nextInterval: 5 });
      const c = await post('/api/v1/device/telemetry', { code: CODE_A, transport: 'CELL', timestamp: iso(1000), ...YELLOW, accuracy: 5 });
      expect(c.json).toMatchObject({ zone: 'YELLOW', nextInterval: 300 }); // unchanged: not 5, and its 30 s floor is not lowered either
      env.WIFI_ZONE_PING_INTERVAL_SEC = '1';
      const l = await lora(CODE_A, { ...YELLOW });
      expect(l.json.nextInterval).toBe(300); // LoRa: untouched, and never below 60 whatever the Wi-Fi setting
      const l2 = await lora(CODE_A, { latitude: 43.6552, longitude: 51.157 }); // outside: its own alert cadence, floor 60
      expect(l2.json.nextInterval).toBe(60);
      live.join(farmA.id);
      const c3 = await post('/api/v1/device/telemetry', { code: CODE_A, transport: 'CELL', timestamp: iso(2000), ...YELLOW, accuracy: 5 });
      expect(c3.json.nextInterval).toBe(30); // live (1 s) is lifted to the cellular floor, as before
    });

    it('the heartbeat tells the base the same intervals', async () => {
      gwRow().minIntervalSec = 300;
      expect((await hb({})).json.nextIntervals).toEqual([{ code: CODE_A, sec: 300 }]);
      gwRow().minIntervalSec = 60;
      prisma.tables.animal.find((a) => a.id === animalA.id).isOutsideGeofence = true;
      expect((await hb({})).json.nextIntervals).toEqual([{ code: CODE_A, sec: 60 }]);
    });

    it('the last issued interval is stored; the offline threshold of a LoRa collar follows its CONFIRMED cadence (3 x pollSecOverride, at least 900 s), not that interval', async () => {
      await lora(CODE_A);
      expect(dev().lastIssuedIntervalSec).toBe(300);
      dev().lastIssuedIntervalSec = 3600; // only advisory over HTTP: the collar never got it over the radio
      dev().pollSecOverride = 600;
      dev().lastGatewayId = null; // no base in the way: this is about the threshold only
      const t0 = Date.now();
      dev().lastHeartbeatAt = new Date(t0 - 1000 * 1000);
      expect((await watcher.tick(new Date(t0))).stale).toBe(0); // 1000 s < 1800 s
      expect(alertsOf('DEVICE_OFFLINE')).toHaveLength(0);
      expect((await watcher.tick(new Date(t0 + 900 * 1000))).stale).toBe(1); // 1900 s > 1800 s
      expect(alertsOf('DEVICE_OFFLINE')).toHaveLength(1);
      // a Wi-Fi collar without any issued interval keeps the old 900 s
      dev().lastIssuedIntervalSec = null; dev().lastTransport = null;
      prisma.tables.alert = [];
      dev().lastHeartbeatAt = new Date(t0 - 1000 * 1000);
      expect((await watcher.tick(new Date(t0))).stale).toBe(1);
    });
  });

  // ------------------------------------------------------------------ alerts
  describe('alerts', () => {
    const gatewayDown = (sec = 120) => { gwRow().lastHeartbeatAt = new Date(Date.now() - sec * 1000); };
    const collarSilent = async (min = 20) => {
      await lora(CODE_A); // links the collar to the base
      dev().lastHeartbeatAt = new Date(Date.now() - min * MIN);
    };

    it('a base that never sent a heartbeat raises no GATEWAY_OFFLINE and hides nothing', async () => {
      await collarSilent();
      await watcher.tick(new Date());
      expect(alertsOf('GATEWAY_OFFLINE')).toHaveLength(0);
      expect(alertsOf('DEVICE_OFFLINE')).toHaveLength(1);
    });

    it('a silent base: one GATEWAY_OFFLINE however often the watcher runs, and no DEVICE_OFFLINE for its collars', async () => {
      await collarSilent(16); // 16 min since its last ping, 6 of them with the base down: 10 min of real silence, under the 15 min threshold
      await hb({});
      gatewayDown(360);
      for (let i = 0; i < 3; i++) await watcher.tick(new Date());
      expect(alertsOf('GATEWAY_OFFLINE')).toHaveLength(1);
      expect(alertsOf('GATEWAY_OFFLINE')[0]).toMatchObject({ severity: 'CRITICAL', status: 'ACTIVE', farmId: farmA.id, dedupeKey: `GATEWAY_OFFLINE:${gwA.id}` });
      expect(alertsOf('DEVICE_OFFLINE')).toHaveLength(0);
      expect(dev().status).toBe('ONLINE'); // not marked offline either
      expect(gwRow().offlineSince).toBeInstanceOf(Date);
    });

    it('the base returns: GATEWAY_RESTORED once; a collar that stays silent gets DEVICE_OFFLINE once its silence WITH the base up reaches the threshold', async () => {
      await collarSilent(16);
      await hb({});
      gatewayDown(360);
      await watcher.tick(new Date());
      expect(alertsOf('GATEWAY_OFFLINE')).toHaveLength(1);
      const rs = await Promise.all(Array.from({ length: 5 }, () => hb({}, keyA))); // concurrent heartbeats: one wins the restore
      expect(rs.filter((r) => r.status === 200).length).toBeGreaterThan(0);
      expect(alertsOf('GATEWAY_OFFLINE')[0].status).toBe('RESOLVED');
      expect(alertsOf('GATEWAY_RESTORED')).toHaveLength(1);
      expect(gwRow().offlineSince).toBeNull();
      // the collar's last ping is 16 min old, 6 min of which the base was down: 10 min of silence counts, not 16 and not 0
      const back = gwRow().restoredAt as Date;
      await watcher.tick(new Date());
      expect(alertsOf('DEVICE_OFFLINE')).toHaveLength(0);
      const almost = new Date(back.getTime() + 290_000);
      gwRow().lastHeartbeatAt = almost; // the base keeps talking
      await watcher.tick(almost);
      expect(alertsOf('DEVICE_OFFLINE')).toHaveLength(0); // 10 min + 290 s = 14 min 50 s
      const later = new Date(back.getTime() + 301_000);
      gwRow().lastHeartbeatAt = later;
      await watcher.tick(later);
      expect(alertsOf('DEVICE_OFFLINE')).toHaveLength(1);
      expect(alertsOf('DEVICE_OFFLINE')[0]).toMatchObject({ status: 'ACTIVE', animalId: animalA.id });
    });

    it('a collar that answers after the base is back is fine (no DEVICE_OFFLINE)', async () => {
      await collarSilent(16);
      await hb({});
      gatewayDown(360);
      await watcher.tick(new Date());
      await hb({});
      await lora(CODE_A);
      const later = new Date(Date.now() + 899_000);
      gwRow().lastHeartbeatAt = later;
      await watcher.tick(later);
      expect(alertsOf('DEVICE_OFFLINE')).toHaveLength(0);
    });

    it('a revoked base does not hide its collars: DEVICE_OFFLINE is raised as before', async () => {
      await collarSilent();
      await hb({});
      gatewayDown();
      gwRow().revokedAt = new Date();
      await watcher.tick(new Date());
      expect(alertsOf('GATEWAY_OFFLINE')).toHaveLength(0);
      expect(alertsOf('DEVICE_OFFLINE')).toHaveLength(1);
    });

    it('alert creation is race safe: concurrent raises leave exactly one ACTIVE alert', async () => {
      await Promise.all(Array.from({ length: 12 }, () => alerts.triggerGatewayOffline({ farmId: farmA.id, gatewayId: gwA.id, gatewayName: 'x', lastHeartbeatAt: new Date() })));
      expect(alertsOf('GATEWAY_OFFLINE').filter((a) => a.status === 'ACTIVE')).toHaveLength(1);
      await Promise.all(Array.from({ length: 12 }, () => alerts.triggerConfigStale({ farmId: farmA.id, deviceId: `QAM-${CODE_A}` })));
      expect(alertsOf('CONFIG_STALE')).toHaveLength(1);
    });

    it('COLLAR_AUTONOMOUS: one summary per episode, from a packet with autonomous + events (or a backfill)', async () => {
      await lora(CODE_A, { autonomous: true }); // no events, not a backfill: nothing to summarise
      expect(alertsOf('COLLAR_AUTONOMOUS')).toHaveLength(0);
      await lora(CODE_A, { autonomous: true, backfill: true, ageSec: 3600, timestamp: undefined, events: [{ type: 'ZONE', zone: 'RED', ageSec: 3000 }, { type: 'SIGNAL', level: 'SOUND', ageSec: 2990 }, { type: 'SIGNAL', level: 'VIBRATION', ageSec: 2990 }] });
      await lora(CODE_A, { autonomous: true, backfill: true, ageSec: 3500, timestamp: undefined, events: [{ type: 'SIGNAL', level: 'SOUND', ageSec: 100 }] });
      const a = alertsOf('COLLAR_AUTONOMOUS');
      expect(a).toHaveLength(1);
      expect(a[0]).toMatchObject({ severity: 'WARNING', deviceId: `QAM-${CODE_A}`, animalId: animalA.id }); // it reports a breach
      expect(a[0].message).toMatch(/сигналов 2/);
      expect(a[0].message).toMatch(/выходов за границу 1/);
    });

    it('CONFIG_STALE: only after 2 x interval + 10 min, only for a collar on the link, closed when it takes the version', async () => {
      const first = await lora(CODE_A, { cfgVersion: 0 });
      expect(first.json.cfg).toMatchObject({ version: 1, hasFence: true, stale: true });
      expect(alertsOf('CONFIG_STALE')).toHaveLength(0); // the change is fresh
      dev().cfgVersionAt = new Date(Date.now() - 1100_000); // 2 x 300 + 600 = 1200 s not yet passed
      await lora(CODE_A, { cfgVersion: 0 });
      expect(alertsOf('CONFIG_STALE')).toHaveLength(0);
      dev().cfgVersionAt = new Date(Date.now() - 1300_000);
      await lora(CODE_A, { cfgVersion: 0 });
      await lora(CODE_A, { cfgVersion: 0 });
      expect(alertsOf('CONFIG_STALE')).toHaveLength(1);
      expect(alertsOf('CONFIG_STALE')[0]).toMatchObject({ severity: 'WARNING', status: 'ACTIVE' });
      await lora(CODE_A, { cfgVersion: 1 });
      expect(alertsOf('CONFIG_STALE')[0].status).toBe('RESOLVED');
      dev().cfgAckVersion = null; dev().cfgVersionAt = new Date(Date.now() - 3600_000); // a packet without cfgVersion says nothing
      await lora(CODE_A);
      expect(alertsOf('CONFIG_STALE').filter((a) => a.status === 'ACTIVE')).toHaveLength(0);
    });

    it('BATTERY_LOW exists only with COLLAR_BATTERY_ENABLED: 400 and no alert without it; with it low raises, recovered closes', async () => {
      expect((await lora(CODE_A, { batteryMv: 3300 })).status).toBe(400);
      expect(alertsOf('BATTERY_LOW')).toHaveLength(0);
      env.COLLAR_BATTERY_ENABLED = 'true';
      expect((await lora(CODE_A, { batteryMv: 3800 })).status).toBe(200);
      expect(alertsOf('BATTERY_LOW')).toHaveLength(0);
      expect((await lora(CODE_A, { batteryMv: 3300 })).status).toBe(200);
      expect((await lora(CODE_A, { batteryMv: 3290 })).status).toBe(200);
      expect(alertsOf('BATTERY_LOW')).toHaveLength(1);
      expect(alertsOf('BATTERY_LOW')[0]).toMatchObject({ severity: 'WARNING', status: 'ACTIVE' });
      dev().lastBatteryMv = 3290;
      await lora(CODE_A, { batteryMv: 3900 });
      expect(alertsOf('BATTERY_LOW')[0].status).toBe('RESOLVED');
    });
  });

  // ------------------------------------------------------------------ events -> history
  describe('events and backfill become history', () => {
    it('SIGNAL events are recorded at their real time exactly once; ZONE events stay in the row; a retransmission adds nothing', async () => {
      const packet = { code: CODE_A, transport: 'LORA', ...INSIDE, accuracy: 5, rssi: -95, bootId: boot, seq: 900, events: [{ type: 'SIGNAL', level: 'SOUND', ageSec: 600 }, { type: 'SIGNAL', level: 'VIBRATION', ageSec: 590 }, { type: 'ZONE', zone: 'ORANGE', ageSec: 610 }] };
      expect((await post('/api/v1/device/telemetry', { ...packet, timestamp: iso(500) }, keyA)).status).toBe(200);
      const ev = prisma.tables.signalEvent;
      expect(ev.map((e) => e.level).sort()).toEqual(['SOUND', 'VIBRATION']);
      const sound = ev.find((e) => e.level === 'SOUND');
      expect(Math.abs(sound.at.getTime() - (Date.now() - 600_000))).toBeLessThan(5000);
      expect(sound).toMatchObject({ farmId: farmA.id, animalId: animalA.id, deviceId: `QAM-${CODE_A}` });
      expect(prisma.tables.telemetry.find((t) => t.seq === 900).events.map((e: any) => e.type)).toEqual(['SIGNAL', 'SIGNAL', 'ZONE']);
      await post('/api/v1/device/telemetry', { ...packet, timestamp: iso(1500) }, keyA);
      expect(prisma.tables.signalEvent).toHaveLength(2);
    });

    it('a backfill packet 3 h old: signals recorded at their time, nothing is delivered, an old escape does not shorten the interval', async () => {
      const r = await lora(CODE_A, { backfill: true, ageSec: 3 * 3600, timestamp: undefined, ...OUTSIDE, events: [{ type: 'SIGNAL', level: 'SOUND', ageSec: 3 * 3600 }] });
      expect(r.status).toBe(200);
      expect(r.json.sound).toBe(false);
      expect(prisma.tables.signalEvent).toHaveLength(1);
      expect(Math.abs(prisma.tables.signalEvent[0].at.getTime() - (Date.now() - 3 * 3600_000))).toBeLessThan(5000);
      expect(r.json.nextInterval).toBe(300);
      expect(r.json.command).toBeUndefined();
    });

    it('recorded signals beyond the daily limit raise SIGNAL_LIMIT_REACHED (they cannot be suppressed any more)', async () => {
      await prisma.signalLimit.create({ data: { farmId: farmA.id, level: 'SOUND', dailyLimit: 1, unlimited: false } });
      await lora(CODE_A, { events: [{ type: 'SIGNAL', level: 'SOUND', ageSec: 30 }, { type: 'SIGNAL', level: 'SOUND', ageSec: 20 }] });
      expect(prisma.tables.signalEvent).toHaveLength(2);
      expect(alertsOf('SIGNAL_LIMIT_REACHED')).toHaveLength(1);
    });
  });

  // ------------------------------------------------------------------ misc
  describe('configuration and migration', () => {
    it('a LoRa interval under 60 s in the environment is a startup error', () => {
      const base = { DATABASE_URL: 'x', JWT_SECRET: 'x'.repeat(40) };
      expect(() => validateEnv({ ...base, LORA_LIVE_PING_INTERVAL_SEC: '30' })).toThrow(/LORA_LIVE_PING_INTERVAL_SEC/);
      expect(() => validateEnv({ ...base, LORA_ALERT_PING_INTERVAL_SEC: '59' })).toThrow(/LORA_ALERT_PING_INTERVAL_SEC/);
      expect(() => validateEnv({ ...base, LORA_NORMAL_PING_INTERVAL_SEC: '60', LORA_LIVE_PING_INTERVAL_SEC: '60', GATEWAY_HEARTBEAT_INTERVAL_SEC: '30' })).not.toThrow();
    });

    it('0017 is additive, has a down.sql, and the gateway default minimum is 60', () => {
      const dir = path.join(__dirname, '..', 'prisma', 'migrations', '0017_hardware_v1_commands_gateway_link');
      const sql = fs.readFileSync(path.join(dir, 'migration.sql'), 'utf8');
      expect(fs.existsSync(path.join(dir, 'down.sql'))).toBe(true);
      expect(sql).not.toMatch(/DROP |RENAME|SET NOT NULL|TRUNCATE|DELETE FROM/i);
      expect(sql).toMatch(/ALTER COLUMN "minIntervalSec" SET DEFAULT 60/);
      for (const t of ['GATEWAY_OFFLINE', 'GATEWAY_RESTORED', 'COLLAR_AUTONOMOUS', 'CONFIG_STALE', 'BATTERY_LOW']) expect(sql).toContain(`ADD VALUE '${t}'`);
      expect(sql).toMatch(/CREATE UNIQUE INDEX "device_commands_deviceId_seq_key"/);
      const added = [...sql.matchAll(/ADD COLUMN\s+"(\w+)"\s+([A-Za-z0-9 "()]+?)[,;]\s*$/gm)];
      expect(added.length).toBeGreaterThan(15);
      for (const [, name, type] of added) {
        if (name === 'cmdSeqCounter') expect(type).toMatch(/NOT NULL DEFAULT 0/);
        else expect(type).not.toMatch(/NOT NULL/);
      }
    });
  });
});
