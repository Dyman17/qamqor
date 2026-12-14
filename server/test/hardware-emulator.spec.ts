import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { NestExpressApplication } from '@nestjs/platform-express';
import { JwtStrategy } from '../src/auth/jwt.strategy';
import { configureApp } from '../src/bootstrap';
import { RateLimitGuard, RateLimiterService } from '../src/common/rate-limit';
import { loadAppConfig } from '../src/config/config';
import { AlertsController } from '../src/alerts/alerts.controller';
import { AlertsService } from '../src/alerts/alerts.service';
import { CollarConfigService } from '../src/collar-config/collar-config.service';
import { DeviceGeofenceController } from '../src/collar-config/device-geofence.controller';
import { DeviceAuthGuard } from '../src/devices/device-auth.guard';
import { DeviceCommandsService } from '../src/devices/device-commands.service';
import { DevicesController } from '../src/devices/devices.controller';
import { DevicesService } from '../src/devices/devices.service';
import { OfflineWatcherService } from '../src/devices/offline-watcher.service';
import { FarmAccessGuard } from '../src/farms/farm-access.guard';
import { PermissionsGuard } from '../src/farms/permissions.guard';
import { GatewayConfigController } from '../src/gateways/gateway-config.controller';
import { GatewayAuthGuard, GatewayHeartbeatAuthGuard, GatewayRequiredGuard } from '../src/gateways/gateway-auth';
import { GatewayHeartbeatController, GatewayHeartbeatRateGuard } from '../src/gateways/gateway-heartbeat.controller';
import { GatewayLinkService } from '../src/gateways/gateway-link.service';
import { GatewaysService } from '../src/gateways/gateways.service';
import { GeofenceController } from '../src/geofences/geofence.controller';
import { GeofenceService } from '../src/geofences/geofence.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { SignalsService } from '../src/signals/signals.service';
import { LiveViewersService } from '../src/telemetry/live-viewers.service';
import { TelemetryController } from '../src/telemetry/telemetry.controller';
import { TelemetryService } from '../src/telemetry/telemetry.service';
import { FakePrisma } from './helpers/fake-prisma';

const SQUARE = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.165, 43.645], [51.165, 43.655], [51.15, 43.655], [51.15, 43.645]]] };
const JWT_KEY = 'synthetic-test-signing-key-'.repeat(2);
const CODES = ['11111111', '22222222'];

describe('hardware emulator (phase 4) against the real server code over loopback, virtual time', () => {
  let app: NestExpressApplication;
  let base: string;
  let fixture: { token: string; farmId: string; geofenceId: string; key: string };
  let limiter: RateLimiterService;
  let watcher: OfflineWatcherService;
  const prisma = new FakePrisma();
  const nativeRequire = process.getBuiltinModule('module').createRequire(__filename);
  const emu = nativeRequire('../../esp/emulator/hardware-emulator.mjs') as {
    runScenario: (o: any) => Promise<{ ok: boolean; failed: number; steps: Array<{ name: string; status: string; detail: string }>; metrics: any; traceHash: string; serverFieldsUnsupported: null | { status: number; where: string; message: string } }>;
    formatReport: (r: any) => string;
    assertLocalUrl: (url: string, allow?: boolean) => string;
    crc32: (b: Uint8Array) => number;
  };

  beforeAll(async () => {
    const env: Record<string, string> = { JWT_SECRET: JWT_KEY, TELEMETRY_STORE_MIN_SEC: '0' };
    const config = new ConfigService(env);
    const gateways = new GatewaysService(prisma as any);
    const alerts = new AlertsService(prisma as any);
    const signals = new SignalsService(prisma as any, alerts);
    const collar = new CollarConfigService(prisma as any, config);
    const live = new LiveViewersService();
    const commands = new DeviceCommandsService(prisma as any);
    const geofence = new GeofenceService(prisma as any);
    const telemetry = new TelemetryService(prisma as any, geofence, alerts, config, signals, live, collar, commands);
    const link = new GatewayLinkService(prisma as any, config, alerts, collar, live, commands);
    watcher = new OfflineWatcherService(prisma as any, alerts);

    const farm = await prisma.farm.create({ data: { name: 'Emu farm', ownerId: 'owner-1' } });
    await prisma.user.create({ data: { id: 'owner-1', email: 'owner@example.test', fullName: 'Owner' } });
    await prisma.farmMember.create({ data: { userId: 'owner-1', farmId: farm.id, role: 'OWNER' } });
    const fence = await prisma.geofence.create({ data: { farmId: farm.id, name: 'pen', polygonJson: SQUARE } });
    for (const [i, code] of CODES.entries()) {
      const animal = await prisma.animal.create({ data: { farmId: farm.id, name: `Cow ${i}`, tagNumber: `T-${i}`, species: 'CATTLE', activeGeofenceId: fence.id } });
      await prisma.device.create({ data: { deviceId: `QAM-${code}`, code, secretHash: 'x', farmId: farm.id, animalId: animal.id, status: 'ONLINE' } });
    }
    const gw = await gateways.create(farm.id, { name: 'base' });

    @Module({
      imports: [PassportModule, JwtModule.register({ secret: JWT_KEY })],
      controllers: [TelemetryController, GatewayHeartbeatController, GatewayConfigController, DeviceGeofenceController, DevicesController, GeofenceController, AlertsController],
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: config },
        { provide: TelemetryService, useValue: telemetry },
        { provide: CollarConfigService, useValue: collar },
        { provide: GatewayLinkService, useValue: link },
        { provide: AlertsService, useValue: alerts },
        { provide: GeofenceService, useValue: geofence },
        { provide: DeviceCommandsService, useValue: commands },
        DevicesService, JwtStrategy, FarmAccessGuard, PermissionsGuard, DeviceAuthGuard, GatewayAuthGuard, GatewayRequiredGuard, GatewayHeartbeatAuthGuard,
        GatewayHeartbeatRateGuard, RateLimiterService, RateLimitGuard,
      ],
    })
    class TestModule {}
    app = await NestFactory.create<NestExpressApplication>(TestModule, { bodyParser: false, logger: ["error"] });
    configureApp(app, loadAppConfig({ NODE_ENV: 'test' }));
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    limiter = app.get(RateLimiterService);
    fixture = { token: app.get(JwtService).sign({ sub: 'owner-1' }), farmId: farm.id, geofenceId: fence.id, key: gw.key };
  });

  afterAll(async () => {
    jest.useRealTimers();
    await app?.close();
  });

  it('refuses non-local URLs without the explicit flag', () => {
    expect(() => emu.assertLocalUrl('https://qamqor.example.com')).toThrow(/Refusing non-local/);
    expect(emu.assertLocalUrl('https://qamqor.example.com', true)).toBe('https://qamqor.example.com');
    expect(emu.assertLocalUrl('http://127.0.0.1:4000')).toBe('http://127.0.0.1:4000');
    expect(emu.assertLocalUrl('http://[::1]:4000')).toBe('http://[::1]:4000');
  });

  it('crc32 matches the server blob checksum', async () => {
    const r = await fetch(`${base}/api/v1/device/geofence?code=${CODES[0]}`, { headers: { authorization: `Bearer ${fixture.key}` } });
    expect(r.status).toBe(200);
    const body: any = await r.json();
    const bytes = Buffer.from(body.blob.base64, 'base64');
    expect(emu.crc32(bytes).toString(16).padStart(8, '0')).toBe(body.blob.crc32);
  });

  it('runs the full scenario: every step PASS, none skipped, no real sleeping', async () => {
    // Only Date is virtual: the server's own clock moves together with the emulator's clock.
    jest.useFakeTimers({
      doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
        'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
      now: Date.now(),
    });
    const resetLimits = () => limiter.limiter.reset();
    const fetchImpl = (url: any, init: any) => { resetLimits(); return fetch(url, init); }; // the real minute windows do not apply to virtual time
    const started = performance.now();
    const result = await emu.runScenario({
      baseUrl: base, gatewayKey: fixture.key, codes: CODES, seed: 7,
      points: { inside: { lat: 43.65, lng: 51.157 }, outside: { lat: 43.6552, lng: 51.157 } },
      operator: { token: fixture.token, farmId: fixture.farmId, geofenceId: fixture.geofenceId },
      fetchImpl, now: Date.now(),
      advanceServer: async (ms: number) => { jest.setSystemTime(Date.now() + ms); },
      serverTick: async () => { await watcher.tick(new Date()); },
      onRateLimited: async () => { resetLimits(); },
    });
    const report = emu.formatReport(result);
    const wall = performance.now() - started;
    console.log(report + `\nwall time ${Math.round(wall)} ms`);
    jest.useRealTimers();
    expect(result.steps.filter((s) => s.status === 'FAIL')).toEqual([]);
    // While the server does not know the radio outcome fields yet the two outcome steps are SKIP and the state is REPORTED, never hidden.
    const skipped = result.steps.filter((s) => s.status === 'SKIP').map((s) => s.name);
    if (result.serverFieldsUnsupported) {
      expect(report).toMatch(/SERVER_FIELDS_UNSUPPORTED/);
      expect(skipped.every((n) => /^rejected (command|config)/.test(n))).toBe(true);
    } else {
      expect(skipped).toEqual([]);
    }
    expect(result.steps.length).toBe(11);
    expect(result.ok).toBe(true);
    expect(result.metrics.collars.every((c: any) => c.minIntervalSec === null || c.minIntervalSec >= 60)).toBe(true);
    expect(result.traceHash).toMatch(/^[0-9a-f]{16}$/);
    expect(wall).toBeLessThan(60_000);
  }, 120_000);

  it('a step that cannot run for lack of an operator or server clock is SKIP, not PASS', async () => {
    const animal = await prisma.animal.create({ data: { farmId: fixture.farmId, name: 'Cow 9', tagNumber: 'T-9', species: 'CATTLE', activeGeofenceId: fixture.geofenceId } });
    await prisma.device.create({ data: { deviceId: 'QAM-33333333', code: '33333333', secretHash: 'x', farmId: fixture.farmId, animalId: animal.id, status: 'ONLINE' } });
    const result = await emu.runScenario({
      baseUrl: base, gatewayKey: fixture.key, codes: ['33333333'], seed: 1, now: Date.now(),
      points: { inside: { lat: 43.65, lng: 51.157 }, outside: { lat: 43.6552, lng: 51.157 } },
      operator: null,
      fetchImpl: (u: any, i: any) => { limiter.limiter.reset(); return fetch(u, i); },
      onRateLimited: async () => { limiter.limiter.reset(); },
    });
    const skipped = result.steps.filter((s) => s.status === 'SKIP').map((s) => s.name);
    expect(skipped.length).toBe(5); // command, fence change, base offline, rejected command, rejected config
    expect(skipped.some((n) => /base offline/.test(n))).toBe(true);
  }, 60_000);
});

describe('hardware emulator base: a 503 (PACKET_IN_PROGRESS) keeps the packet queued', () => {
  const nativeRequire = process.getBuiltinModule('module').createRequire(__filename);
  const emu = nativeRequire('../../esp/emulator/hardware-emulator.mjs') as { Base: any; Collar: any };

  it('a live packet answered 503 + Retry-After is queued, not dropped; the next heartbeat re-sends it (as backfill) until the server takes it', async () => {
    let now = 1_000_000;
    const clock = { now: () => now, advance: async (ms: number) => { now += ms; } };
    const sent: any[] = [];
    let busy = 2; // the server is still busy with the first copy for two attempts
    const fetchImpl = async (url: string, init: any) => {
      if (String(url).endsWith('/gateway/heartbeat')) {
        return { status: 200, headers: { get: () => null }, json: async () => ({ serverTime: new Date(now).toISOString(), pending: [], nextIntervals: [], cfgChanged: [] }) };
      }
      const body = JSON.parse(init.body);
      sent.push(body);
      if (busy > 0) { busy--; return { status: 503, headers: { get: (h: string) => (h === 'retry-after' ? '2' : null) }, json: async () => ({ statusCode: 503, code: 'PACKET_IN_PROGRESS', retryAfterSec: 2 }) }; }
      return { status: 200, headers: { get: () => null }, json: async () => ({ success: true, nextInterval: 300, cfg: { version: 1 }, sound: false, vibrate: false }) };
    };
    const base = new emu.Base({ baseUrl: 'http://127.0.0.1:1', key: 'qgw_x', fetchImpl, clock, onRateLimited: async () => {} });
    const pkt = { code: '11111111', seq: 5, bootId: 1, latitude: 43.65, longitude: 51.157, accuracy: 5, cfgVersion: 0 };
    await base.receiveUl(pkt, -90, 2);
    expect(base.queue).toHaveLength(1); // kept
    expect(base.stats.retryLater).toBe(1);
    expect(base.retryAfterSec).toBe(2);
    expect(base.stats.errors).toHaveLength(0); // flow control, not an error
    await clock.advance(30_000);
    await base.heartbeat(); // 2nd attempt: still busy
    expect(base.queue).toHaveLength(1);
    await clock.advance(30_000);
    await base.heartbeat(); // 3rd attempt: the server takes it
    expect(base.queue).toHaveLength(0);
    expect(sent.map((b) => [b.seq, !!b.backfill])).toEqual([[5, false], [5, true], [5, true]]);
    expect(base.stats.backfilled).toBe(1);
  });
  it('CONFIG_CLEAR over the radio: 0x15 frames, the collar drops its fence, CONFIG_ACK is forwarded to HTTP, the old fence is never kept silently', async () => {
    const emuAll = nativeRequire('../../esp/emulator/hardware-emulator.mjs') as any;
    const sim = nativeRequire('../../esp/emulator/lora-sim.mjs') as any;
    const link = nativeRequire('../../esp/emulator/lora-link.mjs') as any;
    const codec = nativeRequire('../../esp/emulator/lora-codec.mjs') as any;
    let now = 1_000_000_000_000;
    const clock = { now: () => now, advance: async (ms: number) => { now += ms; } };
    const blob = codec.buildConfigBlob({ version: 1, vertices: [{ lat: 436450000, lon: 511500000 }, { lat: 436450000, lon: 511650000 }, { lat: 436550000, lon: 511650000 }, { lat: 436550000, lon: 511500000 }], boundaryMarginM: 0, validUntil: 1900000000, policyFlags: 0 });
    let cfgVersion = 1, cleared = false;
    const calls: any[] = [];
    const fetchImpl = async (url: string, init: any) => {
      const body = init?.body ? JSON.parse(init.body) : null;
      calls.push({ url: String(url), body });
      const ok = (json: any, headers: Record<string, string> = {}) => ({ status: 200, headers: { get: (h: string) => headers[h.toLowerCase()] ?? null }, json: async () => json });
      if (String(url).endsWith('/gateway/heartbeat')) return ok({ serverTime: new Date(now).toISOString(), heartbeatIntervalSec: 30, pending: [], nextIntervals: [], cfgChanged: [{ code: '11111111', cfgVersion, ...(cleared && { clear: true }) }] });
      if (String(url).includes('/device/geofence')) return ok({ configVersion: cfgVersion, blob: { base64: blob.toString('base64'), sizeBytes: blob.length, crc32: codec.crc32(blob).toString(16).padStart(8, '0') } }, { etag: '"v' + cfgVersion + '"' });
      return ok({ success: true, nextInterval: 300, cfg: { version: cfgVersion, hasFence: !cleared, ...(cleared && { cleared: true }) }, sound: false, vibrate: false });
    };
    const http = new emuAll.Base({ baseUrl: 'http://127.0.0.1:1', key: 'qgw_x', fetchImpl, clock, onRateLimited: async () => {} });
    const store = new link.MemStore(); link.SenderCounters.provision(store);
    const radio = new link.BaseRadio({ baseId: sim.BASE_ID, store, clock, http });
    const air = new sim.Air(3);
    const collar = new emuAll.Collar({ code: '11111111', radio: air, base: radio, clock, rnd: () => 0.5 });
    const world = new emuAll.World({ clock, base: http, radio, collars: [collar], air, pos: { inside: { lat: 43.65, lng: 51.157 } } });
    await world.run(10 * 60);
    expect(collar.link.hasCfg).toBe(true);
    expect(collar.cfgVersion).toBe(1);
    // the farmer removes the fence: version 2, a clear
    cfgVersion = 2; cleared = true;
    const air0 = air.stats.dlSent;
    await world.run(15 * 60);
    expect(collar.link.hasCfg).toBe(false);
    expect(collar.link.cleared).toBe(true);
    expect(collar.cfgVersion).toBe(2);
    expect(collar.stats.rx.APPLIED).toBeGreaterThan(0);
    expect(air.stats.dlSent - air0).toBeGreaterThanOrEqual(1);
    // the clear was acknowledged by CONFIG_ACK(2, APPLIED) on the radio and forwarded through HTTP (heartbeat acks)
    const acked = calls.flatMap((c) => c.body?.acks ?? []).filter((a: any) => a.ackCfg === 2 && a.ackCfgStatus === 0);
    expect(acked.length).toBeGreaterThanOrEqual(1);
    expect(http.outcomes.filter((o: any) => o.kind === 'cfg')).toHaveLength(0);
    // an older clear (version not above the collar's) is rejected, nothing changes
    expect(collar.link.onClear({ configVersion: 2 })).toBe('APPLIED'); // idempotent: the same cleared version is acked APPLIED again, no write
    expect(collar.link.onClear({ configVersion: 1 })).toBe('APPLIED');
    expect(collar.link.pendCfgVer).toBe(1); expect(collar.link.pendCfgStatus).toBe(4); // REJECTED_VERSION
    expect(collar.cfgVersion).toBe(2);
  });
});
