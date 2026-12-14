import 'reflect-metadata';
import { TelemetryService } from '../src/telemetry/telemetry.service';
import { LiveViewersService } from '../src/telemetry/live-viewers.service';
import { GeofenceService } from '../src/geofences/geofence.service';
import { SignalsService } from '../src/signals/signals.service';
import { AlertsService } from '../src/alerts/alerts.service';
import { SlidingWindowLimiter } from '../src/common/rate-limit';

// Farm budget: a farm behind ONE public IP shares the per-IP limit of 300 requests per minute. The server plans for 200 per minute in total:
// 160 ordinary (continuous short-cadence collars: near the border, on their own protective timer, watched live) + 40 for priority events
// (breach-related MOVED events, first fix, loss). This spec runs N real collar schedulers (esp/emulator, the port of qc_wake.h) against the
// real TelemetryService in VIRTUAL time, with the real per-IP limiter, and reports the steady-state load and the detection bound.
// Synthetic: one pen, one noise level; it is not a field measurement and not a general bound.
const nativeRequire = process.getBuiltinModule('module').createRequire(__filename);
const { EventCollar, WakeReason } = nativeRequire('../../esp/emulator/collar-emulator.mjs') as any;

const poly = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.165, 43.645], [51.165, 43.655], [51.15, 43.655], [51.15, 43.645]]] };
const M_PER_DEG = 111195;
const M_PER_DEG_LON = M_PER_DEG * Math.cos((43.655 * Math.PI) / 180);
const NORTH_EDGE = 43.655;
const T0 = Date.UTC(2026, 11, 14, 8, 0, 0);

function useFakeDate() {
  jest.useFakeTimers({
    now: T0,
    doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
  });
}
afterEach(() => jest.useRealTimers());

function farm(n: number) {
  const animals = new Map<string, any>();
  const prisma: any = {
    // the animal row PERSISTS what the service writes (lastSeenAt above all): the next request reads it back, as the database does
    animal: { update: jest.fn(async ({ where, data }: any) => { const row = animals.get(where.id); if (row) for (const [k, v] of Object.entries(data)) (row as any)[k] = v; }) }, device: { update: jest.fn() },
    telemetry: { create: jest.fn(), findFirst: jest.fn(async () => null) },
    deviceCommand: { findFirst: jest.fn(async () => null), updateMany: jest.fn() },
  };
  const alerts: any = { triggerGeofenceBreach: jest.fn(), resolveGeofenceBreach: jest.fn(), triggerGpsLost: jest.fn(), resolveGpsLost: jest.fn(), restoreDevice: jest.fn() };
  const sp: any = {
    signalLimit: { findMany: jest.fn(async () => []) },
    signalEvent: { findFirst: jest.fn(async () => null), count: jest.fn(async () => 0), createMany: jest.fn(async () => undefined) },
    alert: { findFirst: jest.fn(async () => null), create: jest.fn(async ({ data }: any) => data) },
  };
  const signals = new SignalsService(sp, new AlertsService(sp));
  const config: any = { get: (k: string, d: string) => d };
  const live = new LiveViewersService();
  const svc = new TelemetryService(prisma, new GeofenceService({} as any), alerts, config, signals, live);
  const devices = Array.from({ length: n }, (_, i): any => ({
    id: `d${i}`, deviceId: `QAM-${String(i + 1).padStart(4, '0')}`, code: String(i + 1).padStart(8, '0'), farmId: 'f1', status: 'ONLINE', lastHeartbeatAt: new Date(),
    farm: { timezone: 'Asia/Aqtau' }, animal: { id: `a${i}`, name: `A${i}`, species: 'CATTLE', isOutsideGeofence: false, activeGeofence: { polygonJson: poly } },
  }));
  for (const d of devices) animals.set(d.animal.id, d.animal);
  return { svc, devices, live };
}

// live: a map is open for the farm. flap: every collar's GPS is good 4 s and unusable 8 s (staggered), so FIRST_FIX / LOST / reassess keep firing.
interface Herd { n: number; insideM: number; accuracy: number; speedMps: number; seconds: number; live?: boolean; flap?: boolean }
async function runHerd(h: Herd) {
  useFakeDate();
  const { svc, devices, live } = farm(h.n);
  if (h.live) live.join('f1');
  const limiter = new SlidingWindowLimiter(() => Date.now());
  let status429 = 0;
  const f429: number[] = [];
  const byCode = new Map(devices.map((d) => [d.code, d]));
  const fetchImpl = async (_url: string, init: any) => {
    const body = JSON.parse(init.body);
    const ip = limiter.consume('ip', 300, 60_000);
    if (!ip.allowed) { status429++; const mi = Math.floor((Date.now() - T0) / 60_000); f429[mi] = (f429[mi] ?? 0) + 1; return { status: 429, text: async () => JSON.stringify({ retryAfterSec: ip.retryAfterSec }), headers: { get: () => null } }; }
    const dev = byCode.get(body.code)!;
    const res = await svc.processDeviceTelemetry(dev, { ...body, deviceId: dev.deviceId });
    const date = new Date(Math.floor(Date.now() / 1000) * 1000).toUTCString();
    return { status: 200, text: async () => JSON.stringify({ ...res, code: dev.code }), headers: { get: (k: string) => (k.toLowerCase() === 'date' ? date : null) } };
  };
  const collars = devices.map((d, i) => {
    const c = new EventCollar({ baseUrl: 'http://127.0.0.1:1', code: d.code, epochBaseMs: T0, fetchImpl, jitter: () => ((i * 7919) % 1000) / 1000 });
    c.reset(0, (i * 137) % 5000);                                    // staggered boots
    return { c, d, sleepUntil: 0, notified: true, phase: (i * 311) % 200, sends: [] as number[], inflightUntil: 0 };
  });
  const east = (i: number, tSec: number) => {                         // triangle wave +-400 m at the herd's speed
    if (h.speedMps === 0) return ((i * 13) % 100) - 50;
    const span = 800, p = (tSec * h.speedMps + collars[i].phase * 4) % (2 * span);
    return (p < span ? p : 2 * span - p) - span / 2;
  };
  const perMinute: number[] = [];
  for (let sec = 0; sec <= h.seconds; sec++) {
    const now = sec * 1000;
    for (let i = 0; i < collars.length; i++) {
      const k = collars[i];
      const e = east(i, sec);
      const kmh = h.speedMps * 3.6;
      const good = !h.flap || ((sec + i * 5) % 12) < 4;
      k.c.gps({ valid: good, lat: NORTH_EDGE - h.insideM / M_PER_DEG + (((i * 31 + sec * 17) % 7) - 3) * 0.2 / M_PER_DEG, lng: 51.157 + e / M_PER_DEG_LON, accuracy: h.accuracy, speedKmh: kmh, fixMs: now, epochId: 1 + sec }, now, true);
      if (k.c.takeNotify()) k.notified = true;
      if (now < k.inflightUntil) continue;
      if (!(k.notified || now >= k.sleepUntil)) continue;
      k.notified = false;
      const why = k.c.due(now);
      if (why === WakeReason.NONE) { k.sleepUntil = now + Math.min(Math.max(k.c.waitMs(now), 1), 3_600_000); continue; }
      jest.setSystemTime(T0 + now + 150);
      const out = await k.c.send(now, why, 300);
      k.c.finish(now + 300, out);
      k.notified = true;                                          // the network task looks again right after every attempt (waitForSend)
      k.sends.push(sec);
      while (perMinute.length <= Math.floor(sec / 60)) perMinute.push(0);
      perMinute[Math.floor(sec / 60)]++;
      k.inflightUntil = now + 300;
    }
  }
  jest.useRealTimers();
  const warm = 5;                                                     // minutes
  const steady = perMinute.slice(warm);
  const gaps: number[] = [];
  for (const k of collars) { const s = k.sends.filter((t) => t >= warm * 60); for (let j = 1; j < s.length; j++) gaps.push(s[j] - s[j - 1]); }
  gaps.sort((a, b) => a - b);
  return {
    status429, steady429: f429.slice(warm).reduce((a, b) => a + (b ?? 0), 0), perMinute, f429, steadyMax: Math.max(...steady), steadyMean: steady.reduce((a, b) => a + b, 0) / steady.length,
    gapMedian: gaps[Math.floor(gaps.length / 2)], gapP95: gaps[Math.floor(gaps.length * 0.95)], gapMax: gaps[gaps.length - 1], minutes: steady.length,
  };
}

describe('farm budget: 200 requests per minute in total (160 ordinary + 40 priority), real per-IP limit 300, no 429 in steady state', () => {
  const cases: Array<[string, Herd]> = [
    ['31 stationary, 12 m inside (YELLOW)', { n: 31, insideM: 12, accuracy: 5, speedMps: 0, seconds: 900 }],
    ['31 moving parallel to the border at 4 m/s, 12 m inside', { n: 31, insideM: 12, accuracy: 5, speedMps: 4, seconds: 900 }],
    ['60 moving parallel to the border at 4 m/s, 12 m inside', { n: 60, insideM: 12, accuracy: 5, speedMps: 4, seconds: 900 }],
    ['31 stationary, 30 m inside, accuracy 10 m (GREEN on the protective timer)', { n: 31, insideM: 30, accuracy: 10, speedMps: 0, seconds: 900 }],
  ];
  for (const [name, h] of cases) {
    it(`${name}: steady state below the budget, no 429`, async () => {
      const r = await runHerd(h);
      // eslint-disable-next-line no-console
      console.log(`[herd] ${name}: steady-state requests/min mean ${r.steadyMean.toFixed(0)}, max ${r.steadyMax} (${r.minutes} min), 429 total ${r.status429}, in steady state ${r.steady429}; gap between sends of one collar median ${r.gapMedian} s, p95 ${r.gapP95} s, max ${r.gapMax} s`);
      // eslint-disable-next-line no-console
      console.log(`[herd-detail] ${name}: sends/min ${JSON.stringify(r.perMinute)}; 429/min ${JSON.stringify(r.f429)}`);
      expect(r.steady429).toBe(0);
      expect(r.steadyMax).toBeLessThanOrEqual(200);
    }, 300_000);
  }
});

// ONE pacing rule (review round 4): the permitted interval is computed from the cadence really chosen (including the 1 s live view) and applied to
// everything, and first fix / loss / reassessment belong to the bounded priority policy. Sweep 1..60 collars over the three load shapes.
describe('pacing sweep: live view, moving, flapping GPS, 1..60 collars, no steady-state 429', () => {
  const shapes: Array<[string, Omit<Herd, 'n'>]> = [
    ['live map open, stationary 12 m inside', { insideM: 12, accuracy: 5, speedMps: 0, seconds: 480, live: true }],
    ['moving parallel to the border at 4 m/s', { insideM: 12, accuracy: 5, speedMps: 4, seconds: 480 }],
    ['flapping GPS (4 s good, 8 s unusable, staggered), stationary 30 m inside', { insideM: 30, accuracy: 5, speedMps: 0, seconds: 480, flap: true }],
  ];
  const sizes = [1, 5, 12, 13, 20, 31, 45, 60];
  for (const [name, shape] of shapes) {
    it(`${name}: n = ${sizes.join(', ')}`, async () => {
      const rows: string[] = [];
      for (const n of sizes) {
        const r = await runHerd({ ...shape, n });
        rows.push(`n=${n}: mean ${r.steadyMean.toFixed(0)}/min, max ${r.steadyMax}, 429 ${r.status429} (steady ${r.steady429}), gap median ${r.gapMedian} s`);
        expect(r.steady429).toBe(0);
        expect(r.steadyMax).toBeLessThanOrEqual(200);
      }
      // eslint-disable-next-line no-console
      console.log(`[sweep] ${name}\n  ${rows.join('\n  ')}`);
    }, 600_000);
  }
});

// Clock recovery, measured in SECONDS: the collar's wall clock is wrong after a step; the server's Date header (any reply, also a 400 for a time
// outside the window) brings it back and the collar sends one properly timestamped position at once. The animal row PERSISTS lastSeenAt (a future
// timestamp must not advance the live position time beyond the receive time plus 5 s). Real TelemetryService, virtual time.
describe('clock recovery from the server Date header, in seconds', () => {
  const cases: Array<[string, number]> = [
    ['back 599 s', -599_000], ['back 600 s', -600_000], ['back 601 s (outside the window)', -601_000], ['back 1 day', -86_400_000],
    ['back 3 years', -94_608_000_000], ['forward 90 s', 90_000], ['forward 200 s (outside the window)', 200_000], ['forward 1 day', 86_400_000],
  ];
  const STEP_SEC = 20;
  for (const escape of [false, true]) {
    for (const [name, skewMs] of cases) {
      it(`${name}${escape ? ', the animal escapes during the recovery' : ''}: correct position within 15 s of the first send after the step (escape: RED within 15 s of the step), live time never ahead of receive time + 5 s`, async () => {
        useFakeDate();
        const { svc, devices } = farm(1);
        const dev = devices[0];
        let recoveredAt = -1, redAt = -1, maxLiveAheadMs = -Infinity, discoveredAt = -1;   // discoveredAt: the first send after the step (a collar that stands still only sends on its 300 s timer: the step cannot be noticed earlier)
        let skewApplied = false;
        const fetchImpl = async (_u: string, init: any) => {
          const body = JSON.parse(init.body);
          const date = new Date(Math.floor(Date.now() / 1000) * 1000).toUTCString();
          if (skewApplied && discoveredAt < 0) discoveredAt = (Date.now() - T0) / 1000;
          try {
            const res: any = await svc.processDeviceTelemetry(dev, { ...body, deviceId: dev.deviceId });
            const seen = dev.animal.lastSeenAt ? new Date(dev.animal.lastSeenAt).getTime() : 0;
            if (seen) maxLiveAheadMs = Math.max(maxLiveAheadMs, seen - Date.now());
            if (body.latitude !== undefined && res.positionAccepted && Math.abs(Date.parse(body.timestamp) - Date.now()) <= 3000 && recoveredAt < 0 && discoveredAt >= 0) recoveredAt = (Date.now() - T0) / 1000 - discoveredAt;
            if (escape && res.zone === 'RED' && Math.abs(Date.parse(body.timestamp) - Date.now()) <= 3000 && redAt < 0) redAt = (Date.now() - T0) / 1000 - STEP_SEC;
            return { status: 200, text: async () => JSON.stringify({ ...res, code: dev.code }), headers: { get: (k: string) => (k.toLowerCase() === 'date' ? date : null) } };
          } catch (e: any) {
            return { status: e?.getStatus?.() ?? 500, text: async () => '{}', headers: { get: (k: string) => (k.toLowerCase() === 'date' ? date : null) } };
          }
        };
        const c = new EventCollar({ baseUrl: 'http://127.0.0.1:1', code: dev.code, epochBaseMs: T0, fetchImpl });
        c.reset(0, 0);
        // inside at 100 m; with `escape` the animal walks out 3 s after the step (30 m outside) while the clock is still wrong
        const fix = (sec: number) => ({ valid: true, lat: NORTH_EDGE - (escape && sec >= STEP_SEC + 3 ? -30 : 100) / M_PER_DEG, lng: 51.157, accuracy: 5, speedKmh: 0, fixMs: sec * 1000, epochId: 1 + sec });
        let sleepUntil = 0, notified = true;
        for (let sec = 0; sec <= 400 && (escape ? redAt < 0 : recoveredAt < 0); sec++) {
          const now = sec * 1000;
          if (sec === STEP_SEC && !skewApplied) { (c as any).setClockSkew(skewMs); skewApplied = true; }
          c.gps(fix(sec), now, true);
          if (c.takeNotify()) notified = true;
          if (!(notified || now >= sleepUntil)) continue;
          notified = false;
          const why = c.due(now);
          if (why === WakeReason.NONE) { sleepUntil = now + Math.min(Math.max(c.waitMs(now), 1), 3_600_000); continue; }
          jest.setSystemTime(T0 + now + 150);
          const out = await c.send(now, why, 300);
          c.finish(now + 300, out);
          notified = true;                                              // the network task looks again right after every attempt (waitForSend)
        }
        // eslint-disable-next-line no-console
        console.log(`[clock] ${name}${escape ? ' + escape' : ''}: correct position ${recoveredAt.toFixed(1)} s after the first send that met the wrong clock (at ${discoveredAt.toFixed(0)} s)${escape ? `, RED seen ${redAt.toFixed(1)} s after` : ''}; resyncs ${c.stats.resyncs}; live time ahead of receive time at most ${(maxLiveAheadMs / 1000).toFixed(1)} s`);
        if (!escape) { expect(recoveredAt).toBeGreaterThanOrEqual(0); expect(recoveredAt).toBeLessThanOrEqual(15); }
        if (escape) { expect(redAt).toBeGreaterThanOrEqual(0); expect(redAt).toBeLessThanOrEqual(15); }
        expect(maxLiveAheadMs).toBeLessThanOrEqual(5_000 + 1000);
      }, 120_000);
    }
  }
});
