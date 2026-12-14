import 'reflect-metadata';
import { TelemetryService } from '../src/telemetry/telemetry.service';
import { LiveViewersService } from '../src/telemetry/live-viewers.service';
import { GeofenceService } from '../src/geofences/geofence.service';
import { SignalsService } from '../src/signals/signals.service';
import { AlertsService } from '../src/alerts/alerts.service';

// The collar's cue gate (esp/core/qc_wake.h cueVerdict) with the server's cueSlackM: an automatic cue is discarded when the animal has moved from
// the SUBMITTED position by more than the distance to the nearest policy boundary. This spec checks that the gate does not silence an animal that
// merely STANDS just outside the border with realistic GPS noise: real TelemetryService + the emulator port of the collar, virtual time, GNSS epochs
// at 1 Hz with a random phase (so a new epoch can land inside the 300 ms request), Gaussian noise on both axes.
const nativeRequire = process.getBuiltinModule('module').createRequire(__filename);
const { EventCollar, WakeReason } = nativeRequire('../../esp/emulator/collar-emulator.mjs') as any;

const poly = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.165, 43.645], [51.165, 43.655], [51.15, 43.655], [51.15, 43.645]]] };
const M_PER_DEG = 111195;
const M_PER_DEG_LON = M_PER_DEG * Math.cos((43.655 * Math.PI) / 180);
const NORTH_EDGE = 43.655;
const T0 = Date.UTC(2026, 11, 14, 8, 0, 0);

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  const u = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return (s + 1) / 4294967297; };
  return { u, g: () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u()) };
}

function setup() {
  jest.useFakeTimers({ now: T0, doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  const animal: any = { id: 'a1', name: 'A', species: 'CATTLE', isOutsideGeofence: false, activeGeofence: { polygonJson: poly } };
  const prisma: any = {
    animal: { update: jest.fn(async ({ data }: any) => { Object.assign(animal, data); }) }, device: { update: jest.fn() },
    telemetry: { create: jest.fn(), findFirst: jest.fn(async () => null) },
    deviceCommand: { findFirst: jest.fn(async () => null), updateMany: jest.fn() },
  };
  const alerts: any = { triggerGeofenceBreach: jest.fn(), resolveGeofenceBreach: jest.fn(), triggerGpsLost: jest.fn(), resolveGpsLost: jest.fn(), restoreDevice: jest.fn() };
  const sp: any = {
    signalLimit: { findMany: jest.fn(async () => []) },
    signalEvent: { findFirst: jest.fn(async () => null), count: jest.fn(async () => 0), createMany: jest.fn(async () => undefined) },
    alert: { findFirst: jest.fn(async () => null), create: jest.fn(async ({ data }: any) => data) },
  };
  const svc = new TelemetryService(prisma, new GeofenceService({} as any), alerts, { get: (_k: string, d: string) => d } as any, new SignalsService(sp, new AlertsService(sp)), new LiveViewersService());
  const dev: any = { id: 'd1', deviceId: 'QAM-0001', code: '00000001', farmId: 'f1', status: 'ONLINE', lastHeartbeatAt: new Date(), farm: { timezone: 'Asia/Aqtau' }, animal };
  return { svc, dev };
}

/** A stationary animal `d` m outside; returns { cueAtMs, discarded } measured from the first send. */
async function trial(d: number, sigma: number, seed: number, stripSlack = false) {
  const { svc, dev } = setup();
  const r = rng(seed);
  const fetchImpl = async (_u: string, init: any) => {
    const body = JSON.parse(init.body);
    const res: any = await svc.processDeviceTelemetry(dev, { ...body, deviceId: dev.deviceId });
    if (stripSlack) { delete res.cueSlackM; delete res.cueEscapeKmh; }                       // an old server: the collar falls back to the local rule
    return { status: 200, text: async () => JSON.stringify({ ...res, code: dev.code }), headers: { get: (k: string) => (k.toLowerCase() === 'date' ? new Date(Math.floor(Date.now() / 1000) * 1000).toUTCString() : null) } };
  };
  const c = new EventCollar({ baseUrl: 'http://127.0.0.1:1', code: dev.code, epochBaseMs: T0, fetchImpl });
  c.reset(0, 0);
  let epochN = 0, nextEpoch = Math.floor(r.u() * 1000);
  const feed = (at: number) => {
    const n = r.g() * sigma, e = r.g() * sigma;                                                // metres, north / east
    c.gps({ valid: true, lat: NORTH_EDGE + (d + n) / M_PER_DEG, lng: 51.157 + e / M_PER_DEG_LON, accuracy: 5, speedKmh: Math.abs(r.g()) * 0.6, fixMs: at, epochId: 1 + ++epochN }, at, true);
  };
  let now = 0, discarded = 0, firstSend = -1;
  while (now <= 90_000) {
    while (nextEpoch <= now) { feed(nextEpoch); nextEpoch += 1000; }
    const why = c.due(now);
    if (why === WakeReason.NONE) { now += 100; continue; }
    if (firstSend < 0) firstSend = now;
    jest.setSystemTime(T0 + now + 150);
    const out = await c.send(now, why, 300);
    while (nextEpoch <= now + 300) { feed(nextEpoch); nextEpoch += 1000; }                     // a new GNSS epoch can land inside the request
    c.finish(now + 300, out);

    now += 300;
    if (out.cue?.wanted) {
      if (out.cue.sound) { jest.useRealTimers(); return { cueAtMs: now - firstSend, discarded }; }
      discarded++;
    }
  }
  jest.useRealTimers();
  return { cueAtMs: Infinity, discarded };
}

describe('cue gate: an animal standing just outside the border still gets its first cue', () => {
  const table: string[] = [];
  for (const d of [1, 3, 10]) {
    for (const sigma of [1, 2]) {
      it(`stands ${d} m outside, GPS noise sigma ${sigma} m per axis: first cue promptly`, async () => {
        const times: number[] = [];
        let discards = 0;
        for (let seed = 1; seed <= (process.env.DBG ? 3 : 120); seed++) {
          const t = await trial(d, sigma, seed * 7919 + d * 31 + sigma);
          times.push(t.cueAtMs); discards += t.discarded;
        }
        times.sort((a, b) => a - b);
        const p = (q: number) => times[Math.min(times.length - 1, Math.floor(times.length * q))];
        const line = `${d} m outside, sigma ${sigma} m: first cue after p50 ${(p(0.5) / 1000).toFixed(1)} s, p95 ${(p(0.95) / 1000).toFixed(1)} s, max ${(times[times.length - 1] / 1000).toFixed(1)} s; discarded cues per trial ${(discards / times.length).toFixed(2)} (120 trials)`;
        table.push(line);
        // eslint-disable-next-line no-console
        console.log(`[cue-gate] ${line}`);
        // cueRetry is bounded on the server (a cue issued <= 30 s ago, at most 6 in a row), so at 1 m outside, where the cue slack (~0.9 m) is below
        // the GPS noise itself, the collar's gate can discard several cues in a row: the first PLAYED cue then waits for the next ordinary one (60 s).
        // Farther out (>= 3 m) it stays prompt. The bound at 1 m is deliberately looser: p95 within 60 s, at most 5 % of the trials without a cue in 90 s.
        const finite = times.filter((x) => Number.isFinite(x)).length / times.length;
        if (d >= 3) {
          expect(finite).toBe(1);
          expect(p(0.95)).toBeLessThanOrEqual(20_000);
          expect(times[times.length - 1]).toBeLessThanOrEqual(sigma > 1 ? 60_000 : 20_000);
        } else {
          expect(finite).toBeGreaterThanOrEqual(0.95);
          expect(p(0.95)).toBeLessThanOrEqual(60_000);
        }
      }, 300_000);
    }
  }
});
