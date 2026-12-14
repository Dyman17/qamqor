import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { configureApp } from '../src/bootstrap';
import { RateLimitGuard, RateLimiterService } from '../src/common/rate-limit';
import { loadAppConfig } from '../src/config/config';
import { AlertsService } from '../src/alerts/alerts.service';
import { CollarConfigService } from '../src/collar-config/collar-config.service';
import { DeviceAuthGuard } from '../src/devices/device-auth.guard';
import { DeviceCommandsService } from '../src/devices/device-commands.service';
import { GatewayAuthGuard, GatewayRequiredGuard } from '../src/gateways/gateway-auth';
import { GeofenceService } from '../src/geofences/geofence.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { SignalsService } from '../src/signals/signals.service';
import { LiveViewersService } from '../src/telemetry/live-viewers.service';
import { TelemetryController } from '../src/telemetry/telemetry.controller';
import { TelemetryService } from '../src/telemetry/telemetry.service';
import { FakePrisma } from './helpers/fake-prisma';

// Synthetic crossing -> server breach alert, Wi-Fi collar, virtual time, real Nest code over loopback on in-memory Prisma.
// Never a real database, never a real server: the emulator refuses non-loopback URLs. See esp/emulator/wifi-latency.mjs for what is modelled.
const SQUARE = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.165, 43.645], [51.165, 43.655], [51.15, 43.655], [51.15, 43.645]]] };
const CODE = '00012345';
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 14, 8, 0, 0);

const nativeRequire = process.getBuiltinModule('module').createRequire(__filename);
const lat = nativeRequire('../../esp/emulator/wifi-latency.mjs') as {
  runCrossingTrials: (o: any) => Promise<any>;
  runSteady: (o: any) => Promise<any>;
  simulate: (o: any) => Promise<any>;
  runScenario: (o: any) => Promise<any>;
};

describe('Wi-Fi collar: synthetic crossing to the server breach alert (virtual time, loopback, in-memory Prisma)', () => {
  let app: NestExpressApplication;
  let base: string;
  const prisma = new FakePrisma();
  const env: Record<string, string> = { TELEMETRY_STORE_MIN_SEC: '10' };
  let animalId: string;
  let trial = 0;

  beforeAll(async () => {
    // virtual Date from the start: the rate limiter and the server clock read it
    jest.useFakeTimers({
      now: T0,
      doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
        'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
    });
    const config = { get: (k: string, d?: any) => env[k] ?? d } as unknown as ConfigService;
    const alerts = new AlertsService(prisma as any);
    const signals = new SignalsService(prisma as any, alerts);
    const collar = new CollarConfigService(prisma as any, config);
    const live = new LiveViewersService();
    const commands = new DeviceCommandsService(prisma as any);
    const telemetry = new TelemetryService(prisma as any, new GeofenceService(prisma as any), alerts, config, signals, live, collar, commands);
    const farm = await prisma.farm.create({ data: { name: 'Latency farm', ownerId: 'owner-1' } });
    const fence = await prisma.geofence.create({ data: { farmId: farm.id, name: 'pen', polygonJson: SQUARE } });
    const animal = await prisma.animal.create({ data: { farmId: farm.id, name: 'Cow', tagNumber: 'T-1', species: 'CATTLE', activeGeofenceId: fence.id } });
    animalId = animal.id;
    await prisma.device.create({ data: { deviceId: `QAM-${CODE}`, code: CODE, secretHash: 'x', farmId: farm.id, animalId: animal.id, status: 'ONLINE' } });

    @Module({
      controllers: [TelemetryController],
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
  });
  afterAll(async () => {
    jest.useRealTimers();
    await app?.close();
  });

  const breachCount = () => prisma.tables.alert.filter((a: any) => a.type === 'GEOFENCE_BREACH').length;
  async function makeEnv(i: number) {
    trial++;
    prisma.tables.alert = [];
    const a = prisma.tables.animal.find((x: any) => x.id === animalId)!;
    Object.assign(a, { isOutsideGeofence: false, lastSeenAt: null, lastLatitude: null, lastLongitude: null });
    const epochBaseMs = T0 + trial * 2 * DAY;
    jest.setSystemTime(epochBaseMs);
    return {
      baseUrl: base, code: CODE, epochBaseMs, fetchImpl: fetch,
      setServerTime: (ms: number) => jest.setSystemTime(ms), breachCount, i,
    };
  }
  const modes = {
    before: { eventsEnabled: false, zoneSec: '300' },   // old firmware (timer only) and the old server cadence (300 s up to the border)
    serverOnly: { eventsEnabled: false, zoneSec: '5' }, // old firmware, new server cadence
    after: { eventsEnabled: true, zoneSec: '5' },       // new firmware and new server cadence
  } as const;
  type Mode = keyof typeof modes;
  const useMode = (m: Mode) => { env.WIFI_ZONE_PING_INTERVAL_SEC = modes[m].zoneSec; };
  const fmt = (ms: number) => (ms / 1000).toFixed(1) + ' s';

  const results: Record<string, any> = {};

  it.each(['before', 'serverOnly', 'after'] as Mode[])('crossing latency, mode %s (60 trials, random phase against the 300 s timer)', async (m) => {
    useMode(m);
    const res = await lat.runCrossingTrials({ trials: 60, seed: 11, eventsEnabled: modes[m].eventsEnabled, makeEnv });
    results[m] = res;
    console.log(`[latency ${m}] trials ${res.trials}, missed ${res.missed}, early (excluded from the figures) ${res.early}${res.early ? ` (earliest ${fmt(res.earliest)})` : ''}, counted ${res.counted}/${res.trials}: min ${fmt(res.min)}, p50 ${fmt(res.p50)}, mean ${fmt(res.mean)}, p95 ${fmt(res.p95)}, max ${fmt(res.max)}; requests per trial ${res.requestsPerTrialMean.toFixed(1)}; statuses ${JSON.stringify([...new Set(res.rows.flatMap((r: any) => r.statuses))])}; same-second sends ${res.sameSecond}`);
    if (m === 'after') {
      const worst = [...res.rows].sort((a: any, b: any) => b.latencyMs - a.latencyMs)[0];
      console.log('[worst after] latency', worst.latencyMs, 'cross at', worst.crossMs, JSON.stringify(worst.sends.filter((x: any) => x.at > worst.crossMs - 15000)));
    }
    expect(res.missed).toBe(0);
    expect(res.sameSecond).toBe(0);
    expect(res.rows.every((r: any) => r.statuses.length === 1 && r.statuses[0] === 200)).toBe(true);
    expect(res.rows.every((r: any) => r.failed === 0)).toBe(true);
    // exactly one breach alert per trial is checked by the runner stopping at the first one; here the table must have kept exactly one
    expect(breachCount()).toBe(1);
  }, 600_000);

  it('the event path brings the alert within seconds, the timer alone does not', () => {
    const { before, serverOnly, after } = results;
    expect(before.p50).toBeGreaterThan(30_000);               // 300 s timer: the wait is random in [0, 300)
    expect(before.max).toBeGreaterThan(200_000);
    // the 5 s cadence only starts after the server has SEEN a point in YELLOW/ORANGE/RED: with the 300 s timer nothing is seen in time
    expect(serverOnly.p95).toBeLessThanOrEqual(before.p95);
    expect(serverOnly.p50).toBeGreaterThan(30_000);
    expect(after.p95).toBeLessThanOrEqual(3_500);
    expect(after.max).toBeLessThanOrEqual(4_500);
    expect(after.p50).toBeLessThan(serverOnly.p50);
  });

  it('request volume per day: far inside, on the fence line, jitter on the border (virtual hours, counted from the real server replies)', async () => {
    const out: Record<string, any> = {};
    const yFar = (t: number) => -100 + 20 * Math.sin(t / 600_000);                      // wanders 80..120 m inside
    const yLine = (t: number) => -11 + 8 * Math.sin(t / 90_000);                        // grazes along the fence, 3..19 m inside (ORANGE/YELLOW)
    const yStill = () => -4;                                                            // stands 4 m inside (ORANGE), GPS noise 4 m
    for (const m of ['before', 'after'] as Mode[]) {
      useMode(m);
      const far = await lat.runSteady({ hours: 24, path: yFar, eventsEnabled: modes[m].eventsEnabled, env: await makeEnv(0), seed: 5 });
      const line = await lat.runSteady({ hours: 2, path: yLine, eventsEnabled: modes[m].eventsEnabled, env: await makeEnv(0), seed: 6 });
      const still = await lat.runSteady({ hours: 2, path: yStill, eventsEnabled: modes[m].eventsEnabled, env: await makeEnv(0), seed: 7, noiseM: 4 });
      out[m] = { far, line, still };
      for (const [name, r] of Object.entries({ far, line, still }) as any) {
        console.log(`[volume ${m} ${name}] ${r.hours} h: ${r.requests} requests (${Math.round(r.perDay)}/day), by reason ${JSON.stringify(r.byReason)}, peak ${r.maxPerMinute}/min, statuses ${JSON.stringify(r.statuses)}, same-second ${r.sameSecond}`);
        expect(r.statuses).toEqual([200]);                    // never a 429 at the real limits (120/min per code)
        expect(r.sameSecond).toBe(0);
        expect(r.maxPerMinute).toBeLessThanOrEqual(24);       // far below 120/min
      }
    }
    // far from the border the events add (almost) nothing to the 288/day of the timer
    expect(out.after.far.perDay).toBeLessThan(out.before.far.perDay * 1.5);
    // on the fence line the SERVER cadence dominates (5 s = 17280/day); the events add at most the capped extra
    expect(out.after.line.perDay).toBeGreaterThan(out.before.line.perDay);
    expect(out.after.still.byReason.moved).toBeLessThanOrEqual(Math.ceil((2 * 3600) / 12) + 10 + 1);
  }, 600_000);

  // ---- review round 2: slow animals, GPS bias, short excursions, lost replies, an empty token bucket ----
  type Build = (r: { u: () => number }, i: number) => any;
  const stand = (r: { u: () => number }) => Math.round(r.u() * 300 * 1000);
  const walkPath = (standMs: number, startIn: number, v: number) => (t: number) => (t <= standMs ? -startIn : Math.min(60, -startIn + (v * (t - standMs)) / 1000));
  const walkBuild = (v: number, startIn: number, extra: any = {}): Build => (r) => {
    const standMs = stand(r);
    const crossMs = standMs + (startIn / v) * 1000;
    return { path: walkPath(standMs, startIn, v), crossMs, maxMs: crossMs + 400_000, ...extra };
  };
  const excursion = (outSec: number): Build => (r) => {
    const standMs = stand(r);
    const v = 1.4, crossMs = standMs + (60 / v) * 1000, reach = (v * outSec) / 2;        // goes out `reach` m, comes back; outside for ~outSec
    const path = (t: number) => {
      if (t <= standMs) return -60;
      const k = (v * (t - standMs)) / 1000;                                               // metres walked
      return k <= 60 ? -60 + k : k <= 60 + 2 * reach ? Math.max(-60, reach - Math.abs(k - 60 - reach)) : -60 + Math.max(0, 60 + 2 * reach + 60 - k) * 0 + 0;
    };
    return { path, crossMs, maxMs: crossMs + 400_000 };
  };
  const parallelThenOut: Build = (r) => {
    const t1 = 30_000 + Math.round(r.u() * 13_000);
    const path = (t: number) => (t <= t1 ? -21 : Math.min(40, -21 + (6 * (t - t1)) / 1000));
    const pathEast = (t: number) => (6 * Math.min(t, t1)) / 1000;
    return { path, pathEast, crossMs: t1 + 3500, maxMs: t1 + 60_000 };
  };
  const scenarios: Array<[string, Build, number]> = [
    ['walk 1.4 m/s, acc 5', walkBuild(1.4, 60), 40],
    ['slow 0.5 m/s, acc 10 (from 55 m)', walkBuild(0.5, 55, { accuracyM: 10, noiseM: 2 }), 20],
    ['slow 0.2 m/s, acc 10 (from 55 m)', walkBuild(0.2, 55, { accuracyM: 10, noiseM: 2 }), 20],
    ['GPS bias +8 m (reads outward), 1.4 m/s', walkBuild(1.4, 60, { biasM: 8 }), 20],
    ['GPS bias -8 m (reads inward), 1.4 m/s', walkBuild(1.4, 60, { biasM: -8 }), 20],
    ['short excursion 12 s outside', excursion(12), 20],
    ['short excursion 30 s outside', excursion(30), 20],
    ['30 % of replies lost, 1.4 m/s', walkBuild(1.4, 60, { lostReplyP: 0.3 }), 20],
    ['empty token bucket: 6 m/s parallel at 21 m, then out', parallelThenOut, 20],
  ];
  const scen: Record<string, any> = {};
  it.each(['before', 'after'] as Mode[])('scenarios, mode %s: per scenario p50 / p95 / max, missed, early detections', async (m) => {
    useMode(m);
    for (const [name, build, trials] of scenarios) {
      const res = await lat.runScenario({ trials, seed: 21, eventsEnabled: modes[m].eventsEnabled, makeEnv, build });
      scen[`${m}|${name}`] = res;
      if (process.env.WORST && m === 'after' && name.startsWith(process.env.WORST)) { const w = [...res.rows].sort((a: any, b: any) => (b.latencyMs ?? 0) - (a.latencyMs ?? 0))[0]; console.log('[worst]', w.latencyMs, 'cross', w.crossMs, JSON.stringify(w.sends.filter((x: any) => x.at > w.crossMs - 20000 && x.at < w.crossMs + 20000))); }
      const f = (x: number | null) => (x === null ? '-' : fmt(x));
      console.log(`[scenario ${m}] ${name}: trials ${res.trials}, missed ${res.missed}, early ${res.early}${res.early ? ` (earliest ${f(res.earliest)})` : ''}, p50 ${f(res.p50)}, p95 ${f(res.p95)}, max ${f(res.max)}, requests/trial ${res.requestsMean.toFixed(1)}, lost replies ${res.lostReplies}`);
    }
  }, 900_000);

  it('scenario bounds of the new firmware', () => {
    const g = (n: string) => scen[`after|${n}`];
    expect(g('walk 1.4 m/s, acc 5').missed).toBe(0);
    expect(g('walk 1.4 m/s, acc 5').max).toBeLessThanOrEqual(5_000);
    for (const n of ['slow 0.5 m/s, acc 10 (from 55 m)', 'slow 0.2 m/s, acc 10 (from 55 m)']) {
      expect(g(n).missed).toBe(0);
      expect(g(n).max).toBeLessThanOrEqual(13_500);             // protective 5 s + up to 1 s phase jitter + request + the server's own rule: a breach needs the point outside by about its accuracy
    }
    expect(g('empty token bucket: 6 m/s parallel at 21 m, then out').missed).toBe(0);
    expect(g('empty token bucket: 6 m/s parallel at 21 m, then out').max).toBeLessThanOrEqual(7_000);
    expect(g('30 % of replies lost, 1.4 m/s').missed).toBe(0);
    // short excursions: the timer alone misses nearly all of them, the new firmware none
    for (const n of ['short excursion 12 s outside', 'short excursion 30 s outside']) {
      expect(g(n).missed).toBe(0);
      expect(scen[`before|${n}`].missed).toBeGreaterThan(10);
    }
    expect(g('walk 1.4 m/s, acc 5').p95).toBeLessThanOrEqual(3_500);
  });
});
