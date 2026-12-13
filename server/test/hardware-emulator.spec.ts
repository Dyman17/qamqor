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
import { GatewayAuthGuard, GatewayRequiredGuard } from '../src/gateways/gateway-auth';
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
    runScenario: (o: any) => Promise<{ ok: boolean; failed: number; steps: Array<{ name: string; status: string; detail: string }>; metrics: any }>;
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
        DevicesService, JwtStrategy, FarmAccessGuard, PermissionsGuard, DeviceAuthGuard, GatewayAuthGuard, GatewayRequiredGuard,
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
    expect(result.steps.filter((s) => s.status === 'SKIP')).toEqual([]);
    expect(result.steps.length).toBe(9);
    expect(result.ok).toBe(true);
    expect(result.metrics.collars.every((c: any) => c.minIntervalSec === null || c.minIntervalSec >= 60)).toBe(true);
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
    expect(skipped.length).toBe(3);
    expect(skipped.some((n) => /base offline/.test(n))).toBe(true);
  }, 60_000);
});
