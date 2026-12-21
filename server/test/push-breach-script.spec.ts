import 'reflect-metadata';
import { execFile } from 'child_process';
import * as path from 'path';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { configureApp } from '../src/bootstrap';
import { loadAppConfig } from '../src/config/config';
import { PrismaService } from '../src/prisma/prisma.service';
import { RateLimitGuard, RateLimiterService } from '../src/common/rate-limit';
import { DeviceAuthGuard } from '../src/devices/device-auth.guard';
import { GatewayAuthGuard } from '../src/gateways/gateway-auth';
import { TelemetryController } from '../src/telemetry/telemetry.controller';
import { TelemetryService } from '../src/telemetry/telemetry.service';
import { LiveViewersService } from '../src/telemetry/live-viewers.service';
import { GeofenceService } from '../src/geofences/geofence.service';
import { AlertsService } from '../src/alerts/alerts.service';
import { SignalsService } from '../src/signals/signals.service';
import { CollarConfigService } from '../src/collar-config/collar-config.service';
import { FakePrisma } from './helpers/fake-prisma';

// The owner's hand-run tool scripts/push-breach-test.mjs against the real telemetry route (fake database, fake push gate):
// its sequence must create exactly one breach alert and queue exactly one push; without --yes it must send nothing.
const SQUARE = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.165, 43.645], [51.165, 43.655], [51.15, 43.655], [51.15, 43.645]]] };
const INSIDE = '43.6500,51.1570';
const OUTSIDE = '43.6552,51.1570';
const CODE = '11111111';
const SCRIPT = path.join(__dirname, '..', 'scripts', 'push-breach-test.mjs');

const runScript = (args: string[]) =>
  new Promise<{ code: number; out: string; err: string }>((resolve) => {
    execFile(process.execPath, [SCRIPT, ...args], { timeout: 60_000 }, (e: any, out, err) => resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out, err }));
  });

describe('scripts/push-breach-test.mjs', () => {
  let app: NestExpressApplication;
  let base: string;
  const prisma = new FakePrisma();
  const config = { get: (k: string, d?: any) => ({ TELEMETRY_STORE_MIN_SEC: '0' } as any)[k] ?? d } as unknown as ConfigService;
  const gate = { enabled: true, wake: jest.fn() };
  let requests = 0;
  let farm: any;
  const args = (extra: string[] = []) => ['--server', base, '--code', CODE, '--inside', INSIDE, '--outside', OUTSIDE, '--pause-ms', '0', ...extra];

  beforeAll(async () => {
    @Module({
      controllers: [TelemetryController],
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: config },
        { provide: TelemetryService, useFactory: () => {
            const alerts = new AlertsService(prisma as any, gate as any);
            return new TelemetryService(prisma as any, new GeofenceService(prisma as any), alerts, config, new SignalsService(prisma as any, alerts), new LiveViewersService(), new CollarConfigService(prisma as any, config));
          } },
        { provide: CollarConfigService, useFactory: () => new CollarConfigService(prisma as any, config) },
        RateLimiterService, RateLimitGuard, DeviceAuthGuard, GatewayAuthGuard,
      ],
    })
    class TestModule {}
    app = await NestFactory.create<NestExpressApplication>(TestModule, { bodyParser: false, logger: false });
    configureApp(app, loadAppConfig({ NODE_ENV: 'test' }));
    app.use((_req: any, _res: any, next: any) => { requests++; next(); });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    base = base.replace('[::1]', '127.0.0.1');
  });
  afterAll(async () => { await app?.close(); });

  beforeEach(async () => {
    requests = 0;
    gate.wake.mockClear();
    for (const t of Object.keys(prisma.tables)) prisma.tables[t] = [];
    farm = await prisma.farm.create({ data: { name: 'Test farm', ownerId: 'u1' } });
    const fence = await prisma.geofence.create({ data: { farmId: farm.id, name: 'pen', polygonJson: SQUARE } });
    const animal = await prisma.animal.create({ data: { farmId: farm.id, name: 'Test cow', tagNumber: 'T-1', species: 'CATTLE', activeGeofenceId: fence.id } });
    await prisma.device.create({ data: { deviceId: `QAM-${CODE}`, code: CODE, secretHash: 'x', farmId: farm.id, animalId: animal.id, status: 'ONLINE' } });
    await prisma.user.create({ data: { id: 'u1', email: 'u1@t.kz', passwordHash: 'x', fullName: 'u1', passwordChangedAt: null } });
    await prisma.farmMember.create({ data: { userId: 'u1', farmId: farm.id, role: 'OWNER' } });
    await prisma.pushInstallation.create({ data: { id: 'inst-1', userId: 'u1', farmId: farm.id, token: 'fcm-token-01-aaaaaaaaaaaaaaaaaaaaaaaaaaaa', locale: 'ru', consent: true, expiresAt: new Date(Date.now() + 1e9), registeredAt: new Date(Date.now() - 60_000) } });
  });

  it('without --yes it refuses and sends nothing', async () => {
    const r = await runScript(args());
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/--yes/);
    expect(r.out).toMatch(/ТОЛЬКО тестовый ошейник/);
    expect(requests).toBe(0);
    expect(prisma.tables.telemetry).toHaveLength(0);
  });

  it('rejects bad arguments before any request (code, point, non-https remote server)', async () => {
    expect((await runScript(args(['--yes']).map((a) => (a === CODE ? '123' : a)))).code).toBe(2);
    expect((await runScript(args(['--yes']).map((a) => (a === INSIDE ? 'abc' : a)))).code).toBe(2);
    expect((await runScript(['--server', 'http://example.com', '--code', CODE, '--inside', INSIDE, '--outside', OUTSIDE, '--yes'])).code).toBe(2);
    expect(requests).toBe(0);
  });

  it('its sequence creates exactly one breach alert and queues exactly one push', async () => {
    const r = await runScript(args(['--yes']));
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/Шаг 1 из 3/);
    const breaches = prisma.tables.alert.filter((a) => a.type === 'GEOFENCE_BREACH');
    expect(breaches).toHaveLength(1);
    expect(breaches[0]).toMatchObject({ severity: 'CRITICAL', status: 'ACTIVE', farmId: farm.id, isDemo: false });
    expect(prisma.tables.pushOutbox).toHaveLength(1);
    expect(prisma.tables.pushOutbox[0]).toMatchObject({ alertId: breaches[0].id, installationId: 'inst-1', status: 'PENDING' });
    expect(gate.wake).toHaveBeenCalledTimes(1);
    expect(prisma.tables.telemetry.length).toBeGreaterThanOrEqual(5);
  });

  it('--return closes the episode (no second push, alert resolved)', async () => {
    const r = await runScript(args(['--yes', '--return']));
    expect(r.code).toBe(0);
    expect(prisma.tables.pushOutbox).toHaveLength(1);
    expect(prisma.tables.alert.filter((a) => a.type === 'GEOFENCE_BREACH')[0].status).toBe('RESOLVED');
  });

  it('a demo farm (data mode MANUAL) stops the tool with an explanation and queues no push', async () => {
    await prisma.farm.updateMany({ where: { id: farm.id }, data: { dataMode: 'MANUAL' } });
    const r = await runScript(args(['--yes']));
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/демо/);
    expect(prisma.tables.pushOutbox).toHaveLength(0);
  });

  it('an animal without a fence stops the tool (no breach can be created)', async () => {
    await prisma.animal.updateMany({ where: { farmId: farm.id }, data: { activeGeofenceId: null } });
    const r = await runScript(args(['--yes']));
    expect(r.code).toBe(1);
    expect(prisma.tables.alert.filter((a) => a.type === 'GEOFENCE_BREACH')).toHaveLength(0);
    expect(prisma.tables.pushOutbox).toHaveLength(0);
  });
});
