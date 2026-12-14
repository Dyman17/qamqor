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
import { CollarConfigService, CFG_CLEARED_HASH, MAX_CFG_VERSION } from '../src/collar-config/collar-config.service';
import { DeviceCommandsService } from '../src/devices/device-commands.service';
import { geofenceSyncOf } from '../src/devices/devices.service';
import { FakePrisma } from './helpers/fake-prisma';

const SQUARE = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.165, 43.645], [51.165, 43.655], [51.15, 43.655], [51.15, 43.645]]] };
const INSIDE = { latitude: 43.65, longitude: 51.157 };
const CODE = '11111111';
const BARE = '44444444';

describe('collar config clear: a removed fence is cleared on the collar (branch lora-safety)', () => {
  let app: NestExpressApplication;
  let base: string;
  const prisma = new FakePrisma();
  const env: Record<string, string> = {};
  let config: ConfigService;
  let collar: CollarConfigService;
  let limiter: RateLimiterService;
  let farm: any, animal: any, fence: any, key: string;
  let n = 0;

  async function seed() {
    for (const t of Object.keys(prisma.tables)) prisma.tables[t] = [];
    n = 0;
    farm = await prisma.farm.create({ data: { name: 'A', ownerId: 'u1' } });
    fence = await prisma.geofence.create({ data: { farmId: farm.id, name: 'pen', polygonJson: SQUARE } });
    animal = await prisma.animal.create({ data: { farmId: farm.id, name: 'Mira', tagNumber: 'A-1', species: 'CATTLE', activeGeofenceId: fence.id } });
    const bare = await prisma.animal.create({ data: { farmId: farm.id, name: 'Bora', tagNumber: 'B-1', species: 'SHEEP' } });
    await prisma.device.create({ data: { deviceId: `QAM-${CODE}`, code: CODE, secretHash: 'x1', farmId: farm.id, animalId: animal.id, status: 'ONLINE', lastHeartbeatAt: new Date(Date.now() - 60_000) } });
    await prisma.device.create({ data: { deviceId: `QAM-${BARE}`, code: BARE, secretHash: 'x2', farmId: farm.id, animalId: bare.id, status: 'ONLINE', lastHeartbeatAt: new Date(Date.now() - 60_000) } });
    key = (await new GatewaysService(prisma as any).create(farm.id, { name: 'base' })).key;
  }

  beforeAll(async () => {
    env.TELEMETRY_STORE_MIN_SEC = '0';
    config = { get: (k: string, d?: any) => env[k] ?? d } as any;
    const alerts = new AlertsService(prisma as any);
    const signals = new SignalsService(prisma as any, alerts);
    collar = new CollarConfigService(prisma as any, config);
    const live = new LiveViewersService();
    const commands = new DeviceCommandsService(prisma as any);
    const telemetry = new TelemetryService(prisma as any, new GeofenceService(prisma as any), alerts, config, signals, live, collar, commands);
    const link = new GatewayLinkService(prisma as any, config, alerts, collar, live, commands);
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
  const post = async (url: string, body: any) => {
    const r = await fetch(`${base}${url}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  const lora = (over: any = {}, code = CODE) => {
    n++;
    return post('/api/v1/device/telemetry', { code, transport: 'LORA', timestamp: iso(n * 500), ...INSIDE, accuracy: 5, rssi: -95, seq: n, bootId: 1, ...over });
  };
  const hb = async () => { limiter.limiter.reset(); return post('/api/v1/gateway/heartbeat', {}); };
  const entry = (r: any, code = CODE) => r.json.cfgChanged.find((x: any) => x.code === code);
  const geo = async (code = CODE) => {
    const r = await fetch(`${base}/api/v1/device/geofence?code=${code}`, { headers: { authorization: `Bearer ${key}` } });
    return { status: r.status, etag: r.headers.get('etag'), json: (await r.json()) as any };
  };
  const dev = (code = CODE) => prisma.tables.device.find((d) => d.code === code);
  const removeFence = () => { prisma.tables.animal.find((a) => a.id === animal.id).activeGeofenceId = null; };
  const assignFence = (id = fence.id) => { prisma.tables.animal.find((a) => a.id === animal.id).activeGeofenceId = id; };
  /** Builds config v1 and lets the collar ack it. */
  async function configured() {
    const first = await hb();
    expect(entry(first)).toEqual({ code: CODE, cfgVersion: 1 });
    await lora({ cfgVersion: 1 });
  }

  it('a collar that never had a config gets no clear: version stays unset, no cfgChanged', async () => {
    const r = await hb();
    expect(entry(r, BARE)).toBeUndefined();
    expect(dev(BARE).cfgVersion ?? null).toBeNull();
    expect((await geo(BARE)).json).toMatchObject({ configVersion: 0, hasFence: false, cleared: false, blob: null });
  });

  it('fence removed: one cleared version, announced with clear:true until acked, then silent', async () => {
    await configured();
    const before = await geo();
    expect(before.json).toMatchObject({ configVersion: 1, hasFence: true, cleared: false });
    removeFence();
    const r1 = await hb();
    expect(entry(r1)).toEqual({ code: CODE, cfgVersion: 2, clear: true });
    expect(dev().cfgBlobHash).toBe(CFG_CLEARED_HASH);
    expect(dev().cfgValidUntil ?? null).toBeNull();
    // not renewed, not re-issued while pending
    const r2 = await hb();
    expect(entry(r2)).toEqual({ code: CODE, cfgVersion: 2, clear: true });
    expect(Number(dev().cfgVersion)).toBe(2);
    const g = await geo();
    expect(g.json).toMatchObject({ configVersion: 2, hasFence: false, cleared: true, blob: null, reason: 'NO_FENCE' });
    expect(g.etag).not.toBe(before.etag);
    expect(Number(dev().cfgVersion)).toBe(2);
    // an old ack does not satisfy the clear
    await lora({ cfgVersion: 1 });
    expect(entry(await hb())).toEqual({ code: CODE, cfgVersion: 2, clear: true });
    // telemetry: cleared is shown, collar still reports 1 -> stale
    const t = await lora({ cfgVersion: 1 });
    expect(t.json.cfg).toEqual({ version: 2, hasFence: false, cleared: true, stale: true });
    // the ack of the clear
    const acked = await lora({ cfgVersion: 2 });
    expect(acked.json.cfg).toEqual({ version: 2, hasFence: false, cleared: true, stale: false });
    expect(entry(await hb())).toBeUndefined();
    expect(Number(dev().cfgVersion)).toBe(2);
  });

  it('a fence assigned again gets a higher version with a blob, also when it equals the removed fence', async () => {
    await configured();
    removeFence();
    await hb();
    await lora({ cfgVersion: 2 });
    assignFence();
    const r = await hb();
    expect(entry(r)).toEqual({ code: CODE, cfgVersion: 3 });
    const g = await geo();
    expect(g.json).toMatchObject({ configVersion: 3, hasFence: true, cleared: false });
    expect(g.json.blob).not.toBeNull();
    expect(dev().cfgBlobHash).not.toBe(CFG_CLEARED_HASH);
    expect(dev().cfgValidUntil).not.toBeNull();
  });

  it('removal then a quick re-assignment ends in the fence, never in a clear', async () => {
    await configured();
    removeFence();
    await hb(); // v2 clear
    assignFence(fence.id);
    const g = await geo(); // describe() resolves: new blob
    expect(g.json).toMatchObject({ configVersion: 3, hasFence: true, cleared: false });
    expect(entry(await hb())).toEqual({ code: CODE, cfgVersion: 3 });
    const t = await lora({ cfgVersion: 3 });
    expect(t.json.cfg).toEqual({ version: 3, hasFence: true, stale: false });
  });

  it('the intentional reasons clear; VERSION_EXHAUSTED, a database error and an unclaimed device never do', async () => {
    // The decision is taken on the AUTHORITATIVE rows (re-read under the lock), so each case is persisted: a snapshot is not trusted.
    const bow = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.16, 43.655], [51.16, 43.645], [51.15, 43.655], [51.15, 43.645]]] };
    let n = 0;
    const withAnimal = async (label: string, polygon: any | undefined) => {
      const gf = polygon === undefined ? null : await prisma.geofence.create({ data: { farmId: farm.id, name: label, polygonJson: polygon } });
      const an = await prisma.animal.create({ data: { farmId: farm.id, name: label, tagNumber: `T${++n}`, species: 'CATTLE', activeGeofenceId: gf?.id ?? null } });
      return prisma.device.create({ data: { deviceId: `QAM-${label}`, secretHash: label, farmId: farm.id, animalId: an.id, cfgVersion: 5n, cfgBlobHash: 'abc', cfgValidUntil: 99999999999n } });
    };
    for (const [label, polygon, reason] of [
      ['NO_ANIMAL', 'none', 'NO_ANIMAL'],
      ['NO_FENCE', undefined, 'NO_FENCE'],
      ['INVALID_BOUNDARY', { type: 'Polygon', coordinates: [] }, 'INVALID_BOUNDARY'],
    ] as const) {
      const d = polygon === 'none'
        ? await prisma.device.create({ data: { deviceId: `QAM-${label}`, secretHash: label, farmId: farm.id, cfgVersion: 5n, cfgBlobHash: 'abc', cfgValidUntil: 99999999999n } })
        : await withAnimal(label, polygon);
      const r = await collar.resolve({ ...d, animal: null }); // a stale snapshot says "no animal": the rows decide
      expect(r).toMatchObject({ hasFence: false, reason, cleared: true, version: 6, validUntil: null, blob: null });
    }
    // an unsimplifiable polygon (self-intersecting bow tie) is no longer the owner's fence
    const d2 = await withAnimal('bow', bow);
    expect(await collar.resolve({ ...d2, animal: null })).toMatchObject({ hasFence: false, cleared: true, version: 6 });

    const ex = await prisma.device.create({ data: { deviceId: 'QAM-ex', secretHash: 'ex', farmId: farm.id, cfgVersion: BigInt(MAX_CFG_VERSION), cfgBlobHash: 'abc', cfgValidUntil: 99999999999n } });
    const re = await collar.resolve({ ...ex, animal: null });
    expect(re).toMatchObject({ hasFence: false, reason: 'VERSION_EXHAUSTED', cleared: false, version: MAX_CFG_VERSION });
    expect(Number(prisma.tables.device.find((x) => x.deviceId === 'QAM-ex').cfgVersion)).toBe(MAX_CFG_VERSION);

    const un = await prisma.device.create({ data: { deviceId: 'QAM-un', secretHash: 'un', cfgVersion: 5n, cfgBlobHash: 'abc', cfgValidUntil: 99999999999n } });
    expect(await collar.resolve({ ...un, farmId: null, animal: null })).toMatchObject({ hasFence: false, reason: 'NOT_CLAIMED', cleared: false, version: 5 });
    expect(Number(prisma.tables.device.find((x) => x.deviceId === 'QAM-un').cfgVersion)).toBe(5);

    const spy = jest.spyOn(prisma.device, 'update').mockRejectedValueOnce(new Error('db down'));
    const dbd = await prisma.device.create({ data: { deviceId: 'QAM-db', secretHash: 'db', farmId: farm.id, cfgVersion: 5n, cfgBlobHash: 'abc', cfgValidUntil: 99999999999n } });
    await expect(collar.resolve({ ...dbd, animal: null })).rejects.toThrow('db down');
    spy.mockRestore();
    expect(Number(prisma.tables.device.find((x) => x.deviceId === 'QAM-db').cfgVersion)).toBe(5);
  });

  it('a cleared collar is not cleared twice, and never renewed', async () => {
    const d = await prisma.device.create({ data: { deviceId: 'QAM-c', secretHash: 'c', farmId: farm.id, cfgVersion: 7n, cfgBlobHash: CFG_CLEARED_HASH, cfgValidUntil: null } });
    const r = await collar.resolve({ ...d, animal: null }, Date.now() + 365 * 24 * 3600_000);
    expect(r).toMatchObject({ cleared: true, version: 7, validUntil: null });
    expect(Number(prisma.tables.device.find((x) => x.deviceId === 'QAM-c').cfgVersion)).toBe(7);
  });

  it('a heartbeat and a telemetry packet at the same time issue exactly one clear version', async () => {
    await configured();
    removeFence();
    const [a, b, c] = await Promise.all([hb(), lora({ cfgVersion: 1 }), lora({ cfgVersion: 1 })]);
    expect([a.status, b.status, c.status]).toEqual([200, 200, 200]);
    expect(Number(dev().cfgVersion)).toBe(2);
    expect(dev().cfgBlobHash).toBe(CFG_CLEARED_HASH);
    expect(entry(await hb())).toEqual({ code: CODE, cfgVersion: 2, clear: true });
  });

  it('GET /gateway/config lists cleared collars additively', async () => {
    await configured();
    removeFence();
    await hb();
    const r = await fetch(`${base}/api/v1/gateway/config`, { headers: { authorization: `Bearer ${key}` } });
    const j: any = await r.json();
    expect(j.devices.find((x: any) => x.code === CODE)).toEqual({ code: CODE, cfgVersion: 2, hasFence: false, cleared: true });
  });

  describe('geofenceSync (what the farmer sees)', () => {
    const base = (over: any) => ({ cfgVersion: 2n, cfgBlobHash: CFG_CLEARED_HASH, cfgAckVersion: null, cfgAckAt: null, animal: { id: 'a', activeGeofenceId: null }, ...over });
    it('removal pending, then confirmed; an old ack is never "delivered"', () => {
      expect(geofenceSyncOf(base({ cfgAckVersion: 1n }))).toMatchObject({ state: 'NO_FENCE', removal: 'PENDING', configVersion: 2, appliedVersion: 1 });
      expect(geofenceSyncOf(base({ cfgAckVersion: 2n }))).toMatchObject({ state: 'NO_FENCE', removal: 'CONFIRMED' });
    });
    it('the fence is removed but the clear is not issued yet: still removal pending', () => {
      expect(geofenceSyncOf(base({ cfgVersion: 1n, cfgBlobHash: 'abc', cfgAckVersion: 1n }))).toMatchObject({ state: 'NO_FENCE', removal: 'PENDING' });
    });
    it('a fence assigned again over a cleared config is PENDING even if the clear was acked', () => {
      expect(geofenceSyncOf(base({ cfgAckVersion: 2n, animal: { id: 'a', activeGeofenceId: 'g' } }))).toMatchObject({ state: 'PENDING', removal: null });
    });
    it('a collar that never had a config has no removal state', () => {
      // a Wi-Fi collar never stored a polygon: nothing to remove; a LoRa one that never acked may hold it
      expect(geofenceSyncOf(base({ cfgAckVersion: null, lastTransport: 'WIFI' }))).toMatchObject({ state: 'NO_FENCE', removal: null });
      expect(geofenceSyncOf(base({ cfgAckVersion: null, lastTransport: null }))).toMatchObject({ state: 'NO_FENCE', removal: null }); // what a real Wi-Fi collar has
      expect(geofenceSyncOf(base({ cfgAckVersion: null, lastTransport: 'LORA' }))).toMatchObject({ state: 'NO_FENCE', removal: 'PENDING' });
      expect(geofenceSyncOf({ cfgVersion: null, cfgBlobHash: null, animal: { id: 'a', activeGeofenceId: null } })).toMatchObject({ state: 'NO_FENCE', removal: null });
    });
    it('the normal cases are unchanged', () => {
      expect(geofenceSyncOf({ cfgVersion: 3n, cfgBlobHash: 'abc', cfgAckVersion: 3n, animal: { id: 'a', activeGeofenceId: 'g' } }, null, { hasFence: true, blobHash: 'abc' })).toMatchObject({ state: 'SYNCED', removal: null });
      expect(geofenceSyncOf({ cfgVersion: 3n, cfgBlobHash: 'abc', cfgAckVersion: 2n, animal: { id: 'a', activeGeofenceId: 'g' } })).toMatchObject({ state: 'PENDING', removal: null });
    });
  });
});
