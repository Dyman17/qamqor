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
import { GatewayAuthGuard, GatewayRequiredGuard } from '../src/gateways/gateway-auth';
import { GatewaysService } from '../src/gateways/gateways.service';
import { GatewayConfigController } from '../src/gateways/gateway-config.controller';
import { TelemetryController } from '../src/telemetry/telemetry.controller';
import { TelemetryService } from '../src/telemetry/telemetry.service';
import { LiveViewersService } from '../src/telemetry/live-viewers.service';
import { GeofenceService } from '../src/geofences/geofence.service';
import { AlertsService, PROTECTION_WEAK_ALERT_COOLDOWN_MS } from '../src/alerts/alerts.service';
import { SignalsService } from '../src/signals/signals.service';
import { CollarConfigService } from '../src/collar-config/collar-config.service';
import { DevicesService } from '../src/devices/devices.service';
import { OfflineWatcherService } from '../src/devices/offline-watcher.service';
import { AnimalsService } from '../src/animals/animals.service';
import { FakePrisma } from './helpers/fake-prisma';

// protectionWeak / signalled (two optional LoRa flags forwarded by the base), the capabilities list of GET /gateway/config, the stored
// state with its start time, the PROTECTION_WEAK alert (30 min hold, once per 24 h, never a push). Fake database, same as the other hardware-v1 specs.
const SQUARE = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.165, 43.645], [51.165, 43.655], [51.15, 43.655], [51.15, 43.645]]] };
const SQUARE_B = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.17, 43.645], [51.17, 43.655], [51.15, 43.655], [51.15, 43.645]]] };
const INSIDE = { latitude: 43.65, longitude: 51.157 };
const CODE_A = '11111111';
const CODE_B = '22222222';
const MIN = 60_000;
const HOUR = 60 * MIN;
const iso = (ms = 0) => new Date(Date.now() + ms).toISOString();
const ping = (over: any = {}): any => ({ timestamp: iso(-1000), ...INSIDE, accuracy: 5, ...over });
// Only Date is faked: sockets, timers and promises stay real, so HTTP keeps working while the clock jumps.
const ONLY_DATE = ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] as any;
const pushGate = () => ({ enabled: true, wake: jest.fn() });

describe('protectionWeak / signalled (fake database)', () => {
  let app: NestExpressApplication;
  let base: string;
  const prisma = new FakePrisma();
  const env: Record<string, string> = {};
  const config = { get: (k: string, d?: any) => env[k] ?? d } as unknown as ConfigService;
  let gateways: GatewaysService;
  let limiter: RateLimiterService;
  let farmA: any, farmB: any, keyA: string, keyB: string;
  let gate: ReturnType<typeof pushGate>;
  let seq = 0;

  const dev = (code = CODE_A) => prisma.tables.device.find((d) => d.code === code);
  const rows = (code = CODE_A) => prisma.tables.telemetry.filter((t) => t.deviceId === `QAM-${code}`);
  const alertsOf = (t: string) => prisma.tables.alert.filter((a) => a.type === t);
  const listed = async () => (await new DevicesService(prisma as any).listDevices('u1', farmA.id)).find((c: any) => c.code === CODE_A) as any;
  const post = async (body: any, key?: string) => {
    const r = await fetch(`${base}/api/v1/device/telemetry`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify(body),
    });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  /** A live packet of the base: unique (bootId, seq) unless the test passes its own. */
  const lora = (over: any = {}, code = CODE_A, key?: string) => {
    seq++;
    return post({ code, transport: 'LORA', ...ping(), seq, bootId: 1, ...over }, key ?? keyA);
  };
  const capabilities = async (key: string) => {
    const r = await fetch(`${base}/api/v1/gateway/config`, { headers: { authorization: `Bearer ${key}` } });
    return { status: r.status, json: (await r.json()) as any };
  };
  const advance = (ms: number) => jest.setSystemTime(Date.now() + ms);

  beforeAll(async () => {
    gateways = new GatewaysService(prisma as any);
    @Module({
      controllers: [TelemetryController, GatewayConfigController],
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: config },
        { provide: TelemetryService, useFactory: () => {
            const alerts = new AlertsService(prisma as any, gate as any);
            return new TelemetryService(prisma as any, new GeofenceService(prisma as any), alerts, config, new SignalsService(prisma as any, alerts), new LiveViewersService(), new CollarConfigService(prisma as any, config));
          } },
        { provide: CollarConfigService, useFactory: () => new CollarConfigService(prisma as any, config) },
        RateLimiterService, RateLimitGuard, DeviceAuthGuard, GatewayAuthGuard, GatewayRequiredGuard,
      ],
    })
    class TestModule {}
    gate = pushGate();
    app = await NestFactory.create<NestExpressApplication>(TestModule, { bodyParser: false, logger: false });
    configureApp(app, loadAppConfig({ NODE_ENV: 'test' }));
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    limiter = app.get(RateLimiterService);
  });
  afterAll(async () => { await app?.close(); delete process.env.COLLAR_BATTERY_ENABLED; });

  beforeEach(async () => {
    jest.useFakeTimers({ doNotFake: ONLY_DATE, now: Date.now() });
    limiter.limiter.reset();
    for (const k of Object.keys(env)) delete env[k];
    delete process.env.COLLAR_BATTERY_ENABLED;
    env.TELEMETRY_STORE_MIN_SEC = '0';
    gate.wake.mockClear();
    seq = 0;
    for (const t of Object.keys(prisma.tables)) prisma.tables[t] = [];
    farmA = await prisma.farm.create({ data: { name: 'A', ownerId: 'u1' } });
    farmB = await prisma.farm.create({ data: { name: 'B', ownerId: 'u2' } });
    const fenceA = await prisma.geofence.create({ data: { farmId: farmA.id, name: 'pen A', polygonJson: SQUARE } });
    const fenceB = await prisma.geofence.create({ data: { farmId: farmB.id, name: 'pen B', polygonJson: SQUARE_B } });
    const animalA = await prisma.animal.create({ data: { farmId: farmA.id, name: 'Mira', tagNumber: 'A-1', species: 'CATTLE', activeGeofenceId: fenceA.id } });
    const animalB = await prisma.animal.create({ data: { farmId: farmB.id, name: 'Bora', tagNumber: 'B-1', species: 'SHEEP', activeGeofenceId: fenceB.id } });
    await prisma.device.create({ data: { deviceId: `QAM-${CODE_A}`, code: CODE_A, secretHash: 'x1', farmId: farmA.id, animalId: animalA.id, status: 'ONLINE' } });
    await prisma.device.create({ data: { deviceId: `QAM-${CODE_B}`, code: CODE_B, secretHash: 'x2', farmId: farmB.id, animalId: animalB.id } });
    keyA = (await gateways.create(farmA.id, { name: 'base A' })).key;
    keyB = (await gateways.create(farmB.id, { name: 'base B' })).key;
  });
  afterEach(() => { jest.useRealTimers(); });

  // ------------------------------------------------------------------ acceptance
  describe('request shape', () => {
    it('accepted with a gateway key: both flags are stored in the history row, the collar DTO shows the state', async () => {
      const r = await lora({ protectionWeak: true, signalled: true });
      expect(r.status).toBe(200);
      expect(rows()).toHaveLength(1);
      expect(rows()[0]).toMatchObject({ protectionWeak: true, signalled: true });
      const dto = await listed();
      expect(dto.protectionWeak).toBe(true);
      expect(typeof dto.protectionWeakSince).toBe('string');
      advance(5000);
      expect(await lora({ protectionWeak: false, signalled: false })).toMatchObject({ status: 200 });
      expect(rows()[1]).toMatchObject({ protectionWeak: false, signalled: false });
      expect(await listed()).toMatchObject({ protectionWeak: false, protectionWeakSince: null });
    });

    it('only one of the flags is fine (each is optional)', async () => {
      expect((await lora({ signalled: true })).status).toBe(200);
      expect((await lora({ protectionWeak: true })).status).toBe(200);
      expect(rows()[0]).toMatchObject({ signalled: true });
      expect(rows()[0].protectionWeak ?? null).toBeNull();
    });

    it('rejected without a gateway key: 400, nothing is stored (a bare 8-digit code cannot drive the state)', async () => {
      for (const body of [{ protectionWeak: true }, { protectionWeak: false }, { signalled: true }, { signalled: false }]) {
        const r = await post({ code: CODE_A, ...ping(), ...body });
        expect(r.status).toBe(400);
        expect(JSON.stringify(r.json)).toMatch(/gateway key/);
      }
      expect(rows()).toHaveLength(0);
      expect(dev().protectionWeakSince ?? null).toBeNull();
    });

    it('a wrong type is a 400 even with a key (strict DTO)', async () => {
      expect((await lora({ protectionWeak: 'yes' })).status).toBe(400);
      expect((await lora({ signalled: 1 })).status).toBe(400);
      expect(rows()).toHaveLength(0);
    });

    it('the old request shape is unchanged: no flags, no state, no new keys in the row', async () => {
      const wifi = await post({ code: CODE_A, ...ping() });
      expect(wifi.status).toBe(200);
      expect(wifi.json).not.toHaveProperty('cfg');
      expect(rows()[0]).not.toHaveProperty('protectionWeak');
      expect(rows()[0]).not.toHaveProperty('signalled');
      expect((await lora()).status).toBe(200); // a base packet without the flags
      expect(rows()[1]).not.toHaveProperty('protectionWeak');
      expect(dev().protectionWeakSince ?? null).toBeNull();
      expect(dev().protectionStateAt ?? null).toBeNull();
      expect(await listed()).toMatchObject({ protectionWeak: null, protectionWeakSince: null }); // never reported = unknown, not "fine"
      expect(alertsOf('PROTECTION_WEAK')).toHaveLength(0);
    });

    it('farm isolation: the base of another farm cannot report for this collar (same answer as for any foreign collar), state untouched', async () => {
      const foreign = await lora({ protectionWeak: true }, CODE_A, keyB);
      expect(foreign.status).toBe(403);
      const own = await lora({ protectionWeak: true }, CODE_B, keyB);
      expect(own.status).toBe(200);
      expect(dev(CODE_A).protectionWeakSince ?? null).toBeNull();
      expect(rows(CODE_A)).toHaveLength(0);
      expect(dev(CODE_B).protectionWeakSince).toBeTruthy();
    });
  });

  // ------------------------------------------------------------------ capabilities
  describe('GET /gateway/config capabilities', () => {
    it('401 without a key', async () => {
      expect((await fetch(`${base}/api/v1/gateway/config`)).status).toBe(401);
    });

    it('flag off: protectionWeak and signalled, no batteryMv; the field really is a 400 then', async () => {
      const r = await capabilities(keyA);
      expect(r.status).toBe(200);
      expect(r.json.capabilities).toEqual(['protectionWeak', 'signalled']);
      expect(r.json).toMatchObject({ apiLevel: 2 }); // the rest of the answer is unchanged
      expect(Array.isArray(r.json.devices)).toBe(true);
      expect((await lora({ batteryMv: 3800 })).status).toBe(400);
    });

    it('flag on: batteryMv is listed, and the field really is accepted (one condition for both)', async () => {
      env.COLLAR_BATTERY_ENABLED = 'true';
      const r = await capabilities(keyA);
      expect(r.json.capabilities).toEqual(['protectionWeak', 'signalled', 'batteryMv']);
      expect((await lora({ batteryMv: 3800 })).status).toBe(200);
    });

    it('any other value than the string "true" counts as off in both places', async () => {
      env.COLLAR_BATTERY_ENABLED = 'TRUE';
      expect((await capabilities(keyA)).json.capabilities).not.toContain('batteryMv');
      expect((await lora({ batteryMv: 3800 })).status).toBe(400);
    });

    it('every capability is accepted by the telemetry endpoint', async () => {
      env.COLLAR_BATTERY_ENABLED = 'true';
      const caps: string[] = (await capabilities(keyA)).json.capabilities;
      const sample: any = { protectionWeak: false, signalled: false, batteryMv: 3800 };
      for (const c of caps) expect((await lora({ [c]: sample[c] })).status).toBe(200);
    });
  });

  // ------------------------------------------------------------------ state
  describe('stored state', () => {
    it('weak run: since = the first live sample, kept while weak, cleared by false, a new run starts a new since', async () => {
      await lora({ protectionWeak: true, timestamp: iso(-1000) });
      const first = dev().protectionWeakSince as Date;
      expect(first).toBeInstanceOf(Date);
      advance(5 * MIN);
      await lora({ protectionWeak: true });
      expect(dev().protectionWeakSince).toEqual(first);
      expect((await listed()).protectionWeakSince).toBe(first.toISOString());
      advance(5 * MIN);
      await lora({ protectionWeak: false });
      expect(dev().protectionWeakSince).toBeNull();
      advance(MIN);
      await lora({ protectionWeak: true });
      expect((dev().protectionWeakSince as Date).getTime()).toBeGreaterThan(first.getTime());
    });

    it('a live packet older than the one that set the state changes nothing (but is kept as history)', async () => {
      await lora({ protectionWeak: true, timestamp: iso(-1000) });
      const before = { since: dev().protectionWeakSince, at: dev().protectionStateAt };
      await lora({ protectionWeak: false, timestamp: iso(-3 * MIN) });
      expect({ since: dev().protectionWeakSince, at: dev().protectionStateAt }).toEqual(before);
      expect(rows()).toHaveLength(2);
      expect(rows()[1]).toMatchObject({ protectionWeak: false });
    });

    it('a packet with the same sample time is not newer', async () => {
      const t = iso(-2000);
      await lora({ protectionWeak: true, timestamp: t });
      await lora({ protectionWeak: false, timestamp: t });
      expect(dev().protectionWeakSince).toBeTruthy();
    });

    it('a backfill packet adds history but never changes the current state, either way', async () => {
      await lora({ protectionWeak: true, signalled: true, backfill: true, timestamp: iso(-20 * MIN) });
      expect(dev().protectionWeakSince ?? null).toBeNull();
      expect(rows()[0]).toMatchObject({ protectionWeak: true, signalled: true, backfill: true });
      await lora({ protectionWeak: true, timestamp: iso(-1000) });
      const since = dev().protectionWeakSince;
      expect(since).toBeTruthy();
      await lora({ protectionWeak: false, signalled: false, backfill: true, timestamp: iso(-2000) });
      expect(dev().protectionWeakSince).toEqual(since);
      expect(rows()).toHaveLength(3);
    });

    it('a packet whose collar clock was not valid (timeValid false) is history too', async () => {
      await lora({ protectionWeak: true, timeValid: false, ageSec: 10, timestamp: undefined });
      expect(dev().protectionWeakSince ?? null).toBeNull();
      expect(rows()[0]).toMatchObject({ protectionWeak: true });
    });

    it('a retransmitted packet (same bootId, seq) changes nothing and writes no second row', async () => {
      await lora({ protectionWeak: true, seq: 7 });
      const st = { since: dev().protectionWeakSince, at: dev().protectionStateAt };
      advance(MIN);
      const again = await lora({ protectionWeak: false, seq: 7 });
      expect(again.status).toBe(200);
      expect({ since: dev().protectionWeakSince, at: dev().protectionStateAt }).toEqual(st);
      expect(rows()).toHaveLength(1);
      expect(rows()[0].protectionWeak).toBe(true);
    });

    it('a Wi-Fi style duplicate (same timestamp, no seq) from the base changes nothing either', async () => {
      const t = iso(-1000);
      await post({ code: CODE_A, transport: 'CELL', ...ping({ timestamp: t }), seq: 1, bootId: 1, protectionWeak: true }, keyA);
      const st = dev().protectionStateAt;
      await post({ code: CODE_A, transport: 'CELL', ...ping({ timestamp: t }), seq: 1, bootId: 1, protectionWeak: false }, keyA);
      expect(dev().protectionStateAt).toEqual(st);
      expect(dev().protectionWeakSince).toBeTruthy();
    });
  });

  // ------------------------------------------------------------------ alert
  describe('PROTECTION_WEAK alert', () => {
    /** Live weak packets every 5 minutes; returns after `minutes` of weak state. */
    const weakFor = async (minutes: number) => {
      for (let m = 0; m <= minutes; m += 5) {
        await lora({ protectionWeak: true });
        if (m < minutes) advance(5 * MIN);
      }
    };

    it('is not raised before the state has held for 30 minutes of live packets, then once, as a WARNING, never a push', async () => {
      await weakFor(25);
      expect(alertsOf('PROTECTION_WEAK')).toHaveLength(0);
      advance(5 * MIN);
      await lora({ protectionWeak: true });
      const a = alertsOf('PROTECTION_WEAK');
      expect(a).toHaveLength(1);
      expect(a[0]).toMatchObject({ severity: 'WARNING', status: 'ACTIVE', farmId: farmA.id, deviceId: `QAM-${CODE_A}`, dedupeKey: `PROTECTION_WEAK:${farmA.id}:QAM-${CODE_A}` });
      for (let i = 0; i < 4; i++) { advance(5 * MIN); await lora({ protectionWeak: true }); }
      expect(alertsOf('PROTECTION_WEAK')).toHaveLength(1);
      expect(prisma.tables.pushOutbox).toHaveLength(0);
      expect(gate.wake).not.toHaveBeenCalled();
    });

    it('backfill and older packets never raise it, even when they say weak', async () => {
      await lora({ protectionWeak: true });
      advance(40 * MIN);
      await lora({ protectionWeak: true, backfill: true, timestamp: iso(-10 * MIN) });
      await lora({ protectionWeak: true, timestamp: iso(-30_000) }); // live, but the run is only one packet old (the gap rule starts a new run)
      expect(alertsOf('PROTECTION_WEAK')).toHaveLength(0);
    });

    it('a silence longer than the allowed gap starts a new run: the old start does not count as "held"', async () => {
      await lora({ protectionWeak: true });
      const first = dev().protectionWeakSince as Date;
      advance(5 * MIN);
      await lora({ protectionWeak: true });
      advance(40 * MIN); // no packets for 40 minutes
      await lora({ protectionWeak: true });
      expect((dev().protectionWeakSince as Date).getTime()).toBeGreaterThan(first.getTime() + 40 * MIN - 1000);
      expect(alertsOf('PROTECTION_WEAK')).toHaveLength(0);
    });

    it('a false packet resets the hold: weak 20 min, clear, weak 20 min raises nothing', async () => {
      await weakFor(20);
      advance(5 * MIN);
      await lora({ protectionWeak: false });
      advance(5 * MIN);
      await weakFor(20);
      expect(alertsOf('PROTECTION_WEAK')).toHaveLength(0);
    });

    it('is resolved by a live packet that reports false; a queued false does not resolve it', async () => {
      await weakFor(30);
      expect(alertsOf('PROTECTION_WEAK')[0].status).toBe('ACTIVE');
      advance(MIN);
      await lora({ protectionWeak: false, backfill: true, timestamp: iso(-2000) });
      expect(alertsOf('PROTECTION_WEAK')[0].status).toBe('ACTIVE');
      await lora({ protectionWeak: false, timestamp: iso(-500) });
      expect(alertsOf('PROTECTION_WEAK')[0]).toMatchObject({ status: 'RESOLVED' });
      expect(alertsOf('PROTECTION_WEAK')[0].resolvedAt).toBeInstanceOf(Date);
    });

    it('an older live false does not resolve it (out of order)', async () => {
      await weakFor(30);
      await lora({ protectionWeak: false, timestamp: iso(-20 * MIN) });
      expect(alertsOf('PROTECTION_WEAK')[0].status).toBe('ACTIVE');
    });

    it('at most once per 24 h per collar: a second held run inside 24 h raises nothing, after 24 h it does', async () => {
      await weakFor(30);
      advance(MIN); await lora({ protectionWeak: false });
      expect(alertsOf('PROTECTION_WEAK')).toHaveLength(1);
      // a new weak run, held 30 min, 2 hours after the alert
      advance(2 * HOUR);
      await weakFor(35);
      expect(alertsOf('PROTECTION_WEAK')).toHaveLength(1);
      advance(MIN); await lora({ protectionWeak: false });
      // 24 h after the FIRST alert it may be raised again
      advance(PROTECTION_WEAK_ALERT_COOLDOWN_MS);
      await weakFor(30);
      expect(alertsOf('PROTECTION_WEAK')).toHaveLength(2);
      expect(alertsOf('PROTECTION_WEAK').filter((a) => a.status === 'ACTIVE')).toHaveLength(1);
      expect(prisma.tables.pushOutbox).toHaveLength(0);
    });

    it('one collar does not use up the limit of another; farms never see each other\'s alerts', async () => {
      for (let m = 0; m <= 30; m += 5) {
        await lora({ protectionWeak: true });
        await lora({ protectionWeak: true }, CODE_B, keyB);
        if (m < 30) advance(5 * MIN);
      }
      const all = alertsOf('PROTECTION_WEAK');
      expect(all).toHaveLength(2);
      expect(all.find((a) => a.farmId === farmA.id)!.deviceId).toBe(`QAM-${CODE_A}`);
      expect(all.find((a) => a.farmId === farmB.id)!.deviceId).toBe(`QAM-${CODE_B}`);
    });

    it('signalled alone never raises an alert', async () => {
      for (let i = 0; i < 10; i++) { await lora({ signalled: true }); advance(5 * MIN); }
      expect(alertsOf('PROTECTION_WEAK')).toHaveLength(0);
    });
  });

  // ------------------------------------------------------------------ BATTERY_LOW through the base
  describe('BATTERY_LOW end to end for a packet forwarded by a base', () => {
    it('flag on: a low voltage raises it, a recovered one closes it, both through the base key', async () => {
      env.COLLAR_BATTERY_ENABLED = 'true';
      process.env.COLLAR_BATTERY_ENABLED = 'true';
      expect((await lora({ batteryMv: 3400 })).status).toBe(200);
      expect(alertsOf('BATTERY_LOW')).toHaveLength(1);
      expect(alertsOf('BATTERY_LOW')[0]).toMatchObject({ severity: 'WARNING', status: 'ACTIVE', deviceId: `QAM-${CODE_A}` });
      expect(dev()).toMatchObject({ lastBatteryMv: 3400, batterySource: 'LORA' });
      expect((await listed())['batt' + 'ery']).toMatchObject({ mv: 3400, source: 'LORA' });
      advance(5 * MIN);
      await lora({ batteryMv: 3900 });
      expect(alertsOf('BATTERY_LOW')[0].status).toBe('RESOLVED');
    });

    it('flag off: the same packet is a 400 and nothing is raised', async () => {
      expect((await lora({ batteryMv: 3400 })).status).toBe(400);
      expect(alertsOf('BATTERY_LOW')).toHaveLength(0);
      expect(rows()).toHaveLength(0);
    });
  });

  // ------------------------------------------------------------------ freshness
  describe('freshness of the reported state', () => {
    it('true only while fresh; stale = null (unknown); a fresh "not weak" = false; never reported = null', async () => {
      expect((await listed()).protectionWeak).toBeNull();
      await lora({ protectionWeak: true });
      expect(await listed()).toMatchObject({ protectionWeak: true });
      advance(14 * MIN);
      expect((await listed()).protectionWeak).toBe(true);
      advance(2 * MIN); // 16 min > the 15 min window of an unconfirmed cadence
      expect(await listed()).toMatchObject({ protectionWeak: null, protectionWeakSince: null });
      await lora({ protectionWeak: false });
      expect(await listed()).toMatchObject({ protectionWeak: false, protectionWeakSince: null });
      advance(16 * MIN);
      expect((await listed()).protectionWeak).toBeNull();
    });

    it('a collar that stops sending the field goes unknown, while its packets without the field keep arriving', async () => {
      await lora({ protectionWeak: true });
      for (let i = 0; i < 4; i++) { advance(5 * MIN); await lora({}); }
      expect((await listed()).protectionWeak).toBeNull();
    });

    it('the window follows the confirmed cadence: 15 min cadence (pollSecOverride 900) keeps the state 31 min', async () => {
      await prisma.device.updateMany({ where: { code: CODE_A }, data: { lastTransport: 'LORA', pollSecOverride: 900 } });
      await lora({ protectionWeak: true });
      advance(30 * MIN);
      expect((await listed()).protectionWeak).toBe(true);
      advance(2 * MIN);
      expect((await listed()).protectionWeak).toBeNull();
    });
  });

  describe('run window and cadence', () => {
    const slow = () => prisma.device.updateMany({ where: { code: CODE_A }, data: { lastTransport: 'LORA', pollSecOverride: 900 } });
    // Packets every 15 min with jitter, ONE lost (a 30 min hole): the run holds and the alert is raised.
    const run = async () => {
      const jitter = [0, 40_000, -50_000, 0, 30_000, -20_000];
      const lost = 2;
      for (let i = 0; i < 6; i++) {
        if (i !== lost) await lora({ protectionWeak: true, timestamp: iso(-1000 + jitter[i]) });
        if (i < 5) advance(15 * MIN);
      }
    };

    it('15 min cadence with jitter and one lost packet: one run, the alert is raised', async () => {
      await slow();
      const first = await (async () => { await lora({ protectionWeak: true }); return dev().protectionWeakSince as Date; })();
      advance(15 * MIN);
      await lora({ protectionWeak: true, timestamp: iso(-1000 + 45_000) });
      advance(30 * MIN); // one packet lost
      await lora({ protectionWeak: true, timestamp: iso(-1000 - 30_000) });
      expect(dev().protectionWeakSince).toEqual(first);
      expect(alertsOf('PROTECTION_WEAK')).toHaveLength(1);
    });

    it('the same traffic with an unconfirmed (default 5 min) cadence is NOT one run: the window stays 15 min', async () => {
      await run();
      expect(alertsOf('PROTECTION_WEAK')).toHaveLength(0);
    });

    it('with the confirmed cadence the whole jittery run with a hole holds', async () => {
      await slow();
      await run();
      expect(alertsOf('PROTECTION_WEAK')).toHaveLength(1);
    });

    it('the window is capped: a huge cadence does not make a day-long silence count as held', async () => {
      await prisma.device.updateMany({ where: { code: CODE_A }, data: { lastTransport: 'LORA', pollSecOverride: 86_400 } });
      await lora({ protectionWeak: true });
      const first = dev().protectionWeakSince as Date;
      advance(3 * HOUR);
      await lora({ protectionWeak: true });
      expect((dev().protectionWeakSince as Date).getTime()).toBeGreaterThan(first.getTime());
    });
  });

  // ------------------------------------------------------------------ races
  describe('optimistic write', () => {
    const spy = () => jest.spyOn(prisma.device, 'updateMany');

    it('a concurrent packet that landed after our read is not overwritten: since is re-derived from the fresh row', async () => {
      const t1 = new Date(Date.now() - 8 * MIN);
      let injected = false;
      const orig = prisma.device.updateMany.bind(prisma.device);
      const s = spy().mockImplementation(((args: any) => {
        if (!injected && args?.data?.protectionStateAt) {
          injected = true;
          const row = dev(); row.protectionWeakSince = t1; row.protectionStateAt = t1; // another packet won the race
        }
        return orig(args);
      }) as any);
      await lora({ protectionWeak: true });
      s.mockRestore();
      expect(dev().protectionWeakSince).toEqual(t1); // our sample continued THEIR run, it did not start a new one from the old read
      expect((dev().protectionStateAt as Date).getTime()).toBeGreaterThan(t1.getTime());
    });

    it('a concurrent packet with a NEWER sample wins: ours is history only', async () => {
      const t9 = new Date(Date.now() + 30_000);
      let injected = false;
      const orig = prisma.device.updateMany.bind(prisma.device);
      const s = spy().mockImplementation(((args: any) => {
        if (!injected && args?.data?.protectionStateAt) { injected = true; const row = dev(); row.protectionWeakSince = null; row.protectionStateAt = t9; }
        return orig(args);
      }) as any);
      await lora({ protectionWeak: true });
      s.mockRestore();
      expect(dev().protectionWeakSince).toBeNull();
      expect(dev().protectionStateAt).toEqual(t9);
    });
  });

  describe('re-run of a taken-over claim', () => {
    it('uses the sample time of the FIRST run (the claim row), not the time of the retry', async () => {
      const t1 = new Date(Date.now() - 2 * MIN);
      const row = await prisma.telemetry.create({ data: { deviceId: `QAM-${CODE_A}`, timestamp: t1, transport: 'LORA', seq: 77, bootId: BigInt(1), claimedAt: new Date(Date.now() - 60_000), processedAt: null, protectionWeak: true } });
      expect(row).toBeTruthy();
      const r = await lora({ protectionWeak: true, seq: 77, timestamp: iso(-500) });
      expect(r.status).toBe(200);
      expect(dev().protectionStateAt).toEqual(t1);
      expect(dev().protectionWeakSince).toEqual(t1);
    });
  });

  // ------------------------------------------------------------------ offline transition
  describe('the collar goes OFFLINE', () => {
    it('the open alert is closed by the offline watcher (DEVICE_OFFLINE covers it); another farm\'s alert is not', async () => {
      process.env.OFFLINE_AFTER_MISSED_PINGS = '3';
      for (let m = 0; m <= 30; m += 5) { await lora({ protectionWeak: true }); if (m < 30) advance(5 * MIN); }
      expect(alertsOf('PROTECTION_WEAK')[0].status).toBe('ACTIVE');
      const foreign = await prisma.alert.create({ data: { farmId: farmB.id, deviceId: `QAM-${CODE_A}`, type: 'PROTECTION_WEAK', severity: 'WARNING', status: 'ACTIVE', message: 'x', dedupeKey: `PROTECTION_WEAK:${farmB.id}:QAM-${CODE_A}` } });
      advance(HOUR);
      const watcher = new OfflineWatcherService(prisma as any, new AlertsService(prisma as any));
      expect((await watcher.tick()).stale).toBeGreaterThan(0);
      expect(alertsOf('PROTECTION_WEAK').find((a) => a.farmId === farmA.id)!.status).toBe('RESOLVED');
      expect(alertsOf('PROTECTION_WEAK').find((a) => a.id === foreign.id)!.status).toBe('ACTIVE');
      expect(alertsOf('DEVICE_OFFLINE')).toHaveLength(1);
      delete process.env.OFFLINE_AFTER_MISSED_PINGS;
    });
  });

  // ------------------------------------------------------------------ rebind / release / delete
  describe('rebind, release, delete', () => {
    let animals: AnimalsService, devices: DevicesService, animalId: string;
    const weakWithAlert = async () => {
      for (let m = 0; m <= 30; m += 5) { await lora({ protectionWeak: true }); if (m < 30) advance(5 * MIN); }
      expect(alertsOf('PROTECTION_WEAK')[0].status).toBe('ACTIVE');
      expect(dev().protectionWeakSince).toBeTruthy();
    };
    beforeEach(() => {
      animals = new AnimalsService(prisma as any);
      devices = new DevicesService(prisma as any);
      animalId = dev().animalId;
    });
    const cleared = () => {
      expect(alertsOf('PROTECTION_WEAK')[0].status).toBe('RESOLVED');
      expect(dev().protectionWeakSince ?? null).toBeNull();
      expect(dev().protectionStateAt ?? null).toBeNull();
    };

    it('release (unassign) closes the alert and resets the state', async () => {
      await weakWithAlert();
      await animals.unassignCollar('u1', farmA.id, animalId);
      cleared();
    });

    it('delete of the animal closes the alert and resets the state', async () => {
      await weakWithAlert();
      await animals.deleteAnimal('u1', farmA.id, animalId);
      cleared();
    });

    it('rebind (another collar on the animal) closes the alert and resets the old collar; re-sending the SAME collar changes nothing', async () => {
      await weakWithAlert();
      await animals.updateAnimal('u1', farmA.id, animalId, { collarId: `QAM-${CODE_A}` } as any);
      expect(alertsOf('PROTECTION_WEAK')[0].status).toBe('ACTIVE');
      expect(dev().protectionWeakSince).toBeTruthy();
      await prisma.device.create({ data: { deviceId: 'QAM-55555555', code: '55555555', secretHash: 'x5', farmId: farmA.id } });
      await animals.updateAnimal('u1', farmA.id, animalId, { collarId: 'QAM-55555555' } as any);
      cleared();
    });

    it('release through the device (PATCH animalId null) closes the alert and resets the state', async () => {
      await weakWithAlert();
      await devices.updateDevice('u1', farmA.id, `QAM-${CODE_A}`, { animalId: null } as any);
      cleared();
    });

    it('delete of the collar closes the alert', async () => {
      await weakWithAlert();
      await devices.deleteDevice('u1', farmA.id, `QAM-${CODE_A}`);
      expect(alertsOf('PROTECTION_WEAK')[0].status).toBe('RESOLVED');
    });

    it('farm scope: another farm\'s open alert of the same code neither hides this farm\'s nor is closed by it', async () => {
      await prisma.alert.create({ data: { farmId: farmB.id, deviceId: `QAM-${CODE_A}`, type: 'PROTECTION_WEAK', severity: 'WARNING', status: 'ACTIVE', message: 'x', dedupeKey: `PROTECTION_WEAK:${farmB.id}:QAM-${CODE_A}` } });
      await weakWithAlert(); // raised although the other farm has an open alert and a fresh one for this code
      expect(alertsOf('PROTECTION_WEAK').filter((a) => a.farmId === farmA.id)).toHaveLength(1);
      advance(MIN);
      await lora({ protectionWeak: false });
      expect(alertsOf('PROTECTION_WEAK').find((a) => a.farmId === farmA.id)!.status).toBe('RESOLVED');
      expect(alertsOf('PROTECTION_WEAK').find((a) => a.farmId === farmB.id)!.status).toBe('ACTIVE');
    });
  });

  // ------------------------------------------------------------------ queries per packet
  describe('queries per packet', () => {
    const cost = async (over: any) => { const c0 = prisma.calls; await lora(over); return prisma.calls - c0; };

    it('a steady "not weak" collar: the flag costs no extra query inside the refresh window, and never a resolve', async () => {
      await lora({ protectionWeak: false });
      advance(MIN);
      const without = await cost({});
      advance(MIN);
      const withFlag = await cost({ protectionWeak: false });
      expect(withFlag - without).toBe(0);
      advance(10 * MIN); // past the refresh interval: one write to refresh the time
      expect(await cost({ protectionWeak: false }) - without).toBeLessThanOrEqual(1);
    });

    it('a steady weak collar with an open alert: only the open-alert check on top of the write', async () => {
      for (let m = 0; m <= 30; m += 5) { await lora({ protectionWeak: true }); if (m < 30) advance(5 * MIN); }
      advance(MIN);
      const without = await cost({});
      advance(MIN);
      const withFlag = await cost({ protectionWeak: true });
      expect(withFlag - without).toBe(1); // the open-alert lookup; the write is skipped (state unchanged, time recent)
    });

    it('a packet with no weak state in the snapshot does not call resolve for false', async () => {
      await lora({ protectionWeak: false });
      advance(10 * MIN);
      const spyResolve = jest.spyOn(AlertsService.prototype, 'resolveProtectionWeak');
      await lora({ protectionWeak: false });
      expect(spyResolve).not.toHaveBeenCalled();
      spyResolve.mockRestore();
    });
  });
});
