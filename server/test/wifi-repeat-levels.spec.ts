import 'reflect-metadata';
import { TelemetryService } from '../src/telemetry/telemetry.service';
import { LiveViewersService } from '../src/telemetry/live-viewers.service';
import { GeofenceService } from '../src/geofences/geofence.service';
import { SignalsService } from '../src/signals/signals.service';
import { AlertsService } from '../src/alerts/alerts.service';

// Review round 5. (1) The repeat rule is ONE thing: a cue of a zone is allowed when the last cue of THAT zone is older than its window (RED 60 s,
// YELLOW / ORANGE 300 s). A second approach to the fence after any rest is cued at once, in every band and at every walking speed. (2) cueRetry is
// a claim of the client: believed only within 30 s of a cue issued to the animal, at most 6 in a row, never recorded and never counted against the
// daily limit. SignalEvent rows mean "issued by the server in a reply", not "played by the collar".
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
function fake() {
  jest.useFakeTimers({ now: T0, doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
}
afterEach(() => jest.useRealTimers());

function setup(dailyLimit: number | null = null) {
  const animal: any = { id: 'a1', name: 'A', species: 'CATTLE', isOutsideGeofence: false, activeGeofence: { polygonJson: poly } };
  const prisma: any = {
    animal: { update: jest.fn(async ({ data }: any) => { Object.assign(animal, data); }) }, device: { update: jest.fn() },
    telemetry: { create: jest.fn(), findFirst: jest.fn(async () => null) },
    deviceCommand: { findFirst: jest.fn(async () => null), updateMany: jest.fn() },
  };
  const alerts: any = { triggerGeofenceBreach: jest.fn(), resolveGeofenceBreach: jest.fn(), triggerGpsLost: jest.fn(), resolveGpsLost: jest.fn(), restoreDevice: jest.fn() };
  const recorded: Array<{ level: string; at: number }> = [];
  const limitAlerts: any[] = [];
  const sp: any = {
    signalLimit: { findMany: jest.fn(async () => (dailyLimit ? [{ level: 'SOUND', dailyLimit, unlimited: false }, { level: 'VIBRATION', dailyLimit, unlimited: false }] : [])) },
    signalEvent: {
      findFirst: jest.fn(async () => null),
      count: jest.fn(async ({ where }: any) => recorded.filter((s) => s.level === where.level).length),
      createMany: jest.fn(async ({ data }: any) => { for (const d of data) recorded.push({ level: d.level, at: new Date(d.at).getTime() }); }),
    },
    alert: { findFirst: jest.fn(async () => null), create: jest.fn(async ({ data }: any) => { limitAlerts.push(data); return data; }) },
  };
  const svc: any = new TelemetryService(prisma, new GeofenceService({} as any), alerts, { get: (_k: string, d: string) => d } as any, new SignalsService(sp, new AlertsService(sp)), new LiveViewersService());
  const dev: any = { id: 'd1', deviceId: 'QAM-0001', code: '00000001', farmId: 'f1', status: 'ONLINE', lastHeartbeatAt: new Date(), farm: { timezone: 'Asia/Aqtau' }, animal };
  return { svc, dev, recorded, limitAlerts };
}

const m = (metresInside: number) => NORTH_EDGE - metresInside / M_PER_DEG; // negative = outside

/** Plain pings (old firmware: no cue gate, no cueRetry) every `stepSec` along `path` (metres inside, negative = outside); returns the cues. */
async function pings(path: (t: number) => number, totalSec: number, stepSec = 1, sigma = 0, seed = 7, dailyLimit: number | null = null) {
  fake();
  const env = setup(dailyLimit);
  const r = rng(seed);
  const cues: Array<{ t: number; zone: string; sound: boolean; vibrate: boolean }> = [];
  for (let t = 0; t <= totalSec; t += stepSec) {
    jest.setSystemTime(T0 + t * 1000);
    const lat = m(path(t)) + (r.g() * sigma) / M_PER_DEG;
    const res: any = await env.svc.processDeviceTelemetry(env.dev, { deviceId: env.dev.deviceId, timestamp: new Date().toISOString(), latitude: lat, longitude: 51.157, accuracy: 5 });
    if (res.sound || res.vibrate) cues.push({ t, zone: res.zone, sound: !!res.sound, vibrate: !!res.vibrate });
  }
  jest.useRealTimers();
  return { cues, ...env };
}

/** Walk from `from` to `to` (metres inside) at `v` m/s starting at `t0`; returns the position at t. */
const seg = (t0: number, from: number, to: number, v: number) => {
  const dur = Math.abs(to - from) / v;
  return { end: t0 + dur, at: (t: number) => from + (to - from) * Math.min(1, Math.max(0, (t - t0) / dur)) };
};

describe('B1: a second approach to the fence is cued at once, whatever the rest in between', () => {
  for (const [band, rest] of [['0-5 m inside (ORANGE)', 2], ['5-20 m inside (YELLOW)', 12], ['more than 20 m inside (GREEN)', 40]] as Array<[string, number]>) {
    for (const v of [1.0, 1.4, 1.8]) {
      it(`rest ${band} for 15 min, second exit at ${v} m/s, stops 15 m outside: RED cue within 3 s of crossing`, async () => {
        const first = seg(60, 40, -15, v);                   // first exit
        const back = seg(first.end + 20, -15, rest, v);      // returns, rests
        const restUntil = back.end + 900;
        const second = seg(restUntil, rest, -15, v);         // second exit
        const crossAt = restUntil + rest / v;
        const path = (t: number) => (t < first.end ? first.at(t) : t < back.end ? back.at(t) : t < restUntil ? rest : second.at(t));
        const r = await pings(path, second.end + 90);
        const red = r.cues.find((c) => c.zone === 'RED' && c.t >= crossAt - 1);
        expect(red).toBeDefined();
        expect(red!.t - crossAt).toBeLessThanOrEqual(3);
        // never more than 2 cues of the same kind in any 60 s after the first minute (ORANGE -> RED escalation), never 2 RED cues within 60 s
        const reds = r.cues.filter((c) => c.zone === 'RED').map((c) => c.t);
        for (let i = 1; i < reds.length; i++) expect(reds[i] - reds[i - 1]).toBeGreaterThanOrEqual(60);
      }, 120_000);
    }
  }

  it('standing 1 m outside with 2 m GPS noise: bounded by the ceiling and not starved', async () => {
    const r = await pings(() => -1, 1800, 1, 2, 5);
    const reds = r.cues.filter((c) => c.zone === 'RED').map((c) => c.t);
    for (let i = 1; i < reds.length; i++) expect(reds[i] - reds[i - 1]).toBeGreaterThanOrEqual(60);
    for (let i = 0; i < r.cues.length; i++) {
      const inWin = r.cues.filter((c) => c.t >= r.cues[i].t && c.t < r.cues[i].t + 60).length;
      expect(inWin).toBeLessThanOrEqual(3);              // RED + ORANGE + YELLOW at most, one each
    }
    expect(reds.length).toBeGreaterThanOrEqual(25);     // 30 min: RED cues about every 60 s, not starved
    expect(reds.length).toBeLessThanOrEqual(31);
  }, 120_000);

  it('old firmware (plain pings every 5 s, no gate, no cueRetry): the second exit after 15 min is cued at once', async () => {
    const rest = 12;
    const exit1 = seg(60, 40, -15, 1.4);
    const in1 = seg(exit1.end + 20, -15, rest, 1.4);
    const exit2 = seg(in1.end + 900, rest, -15, 1.4);
    const p = (t: number) => (t < exit1.end ? exit1.at(t) : t < in1.end ? in1.at(t) : t < in1.end + 900 ? rest : exit2.at(t));
    const r = await pings(p, exit2.end + 60, 5);
    const crossAt = in1.end + 900 + rest / 1.4;
    const red = r.cues.find((c) => c.zone === 'RED' && c.t >= crossAt - 5);
    expect(red).toBeDefined();
    expect(red!.t - crossAt).toBeLessThanOrEqual(6);      // the 5 s cadence of the old firmware
  }, 120_000);
});

// ---- B2: cueRetry ----
const post = (env: ReturnType<typeof setup>, t: number, inside: number, over: any = {}) => {
  jest.setSystemTime(T0 + t * 1000);
  return env.svc.processDeviceTelemetry(env.dev, { deviceId: env.dev.deviceId, timestamp: new Date().toISOString(), latitude: m(inside), longitude: 51.157, accuracy: 5, ...over }) as Promise<any>;
};

describe('B2: cueRetry is bounded, unrecorded and does not use up the daily limit', () => {
  it('is believed only within 30 s of a cue issued to this animal', async () => {
    fake();
    const env = setup();
    expect((await post(env, 0, -30)).sound).toBe(true);                       // the ordinary cue
    expect((await post(env, 10, -30, { cueRetry: true })).sound).toBe(true);  // 10 s later: believed
    const late = await post(env, 40, -30, { cueRetry: true });                // 40 s after the cue: not believed, the 60 s window holds it back
    expect(late.sound || late.vibrate).toBe(false);
  });

  it('is ignored with no cue issued before, and in GREEN', async () => {
    fake();
    const env = setup();
    const first = await post(env, 0, 12, { cueRetry: true });                 // the animal's very first sample: the ordinary cue, not a retry
    expect(first.sound).toBe(true);
    const green = await post(env, 5, 100, { cueRetry: true });
    expect(green.sound || green.vibrate).toBe(false);
    const fresh = setup();
    expect((await post(fresh, 0, 100, { cueRetry: true })).sound).toBe(false);
  });

  it('a retry is not recorded: SignalEvent counts ordinary cues only', async () => {
    fake();
    const env = setup();
    await post(env, 0, -30);                                                  // RED sound + vibration, recorded
    const before = env.recorded.length;
    for (let t = 2; t <= 12; t += 2) await post(env, t, -30, { cueRetry: true });
    expect(env.recorded.length).toBe(before);                                 // up to six retried cues, none recorded
  });

  it('a client that ALWAYS sends cueRetry gains nothing beyond 6 retries per ordinary cue, and the daily limit (20) is not used up', async () => {
    fake();
    const env = setup(20);
    let played = 0;
    for (let t = 0; t < 600; t++) {                                           // standing 10 m outside for 10 min, one request per second, every one with the flag
      const r = await post(env, t, -10, { cueRetry: true });
      if (r.sound) played++;
    }
    const ordinary = env.recorded.filter((x) => x.level === 'SOUND').length;
    expect(ordinary).toBeLessThanOrEqual(11);                                 // 1 + 600 / 60: the ordinary RED clock, untouched by the flag
    expect(ordinary).toBeGreaterThanOrEqual(10);
    expect(played).toBeLessThanOrEqual(ordinary * 7);                         // each ordinary cue + at most 6 retries
    expect(env.limitAlerts.length).toBe(0);                                   // 20/day not reached: retries are not counted
    expect(played).toBeGreaterThan(ordinary);                                 // (the flag did get its bounded retries)
  });

  it('a retry still obeys a daily limit that is already reached', async () => {
    fake();
    const env = setup(1);
    expect((await post(env, 0, -30)).sound).toBe(true);                       // limit 1: used
    const r = await post(env, 5, -30, { cueRetry: true });
    expect(r.sound || r.vibrate).toBe(false);
  });
});

/** The collar emulator against the real service in virtual time, with a slow POST. */
async function slowRun(requestMs: number, seconds: number, dailyLimit: number | null) {
  fake();
  const env = setup(dailyLimit);
  const r = rng(3);
  const fetchImpl = async (_u: string, init: any) => {
    const body = JSON.parse(init.body);
    const res: any = await env.svc.processDeviceTelemetry(env.dev, { ...body, deviceId: env.dev.deviceId });
    return { status: 200, text: async () => JSON.stringify({ ...res, code: env.dev.code }), headers: { get: (k: string) => (k.toLowerCase() === 'date' ? new Date(Math.floor(Date.now() / 1000) * 1000).toUTCString() : null) } };
  };
  const c = new EventCollar({ baseUrl: 'http://127.0.0.1:1', code: env.dev.code, epochBaseMs: T0, fetchImpl });
  c.reset(0, 0);
  let epochN = 0, nextEpoch = 200;
  const feed = (at: number) => {
    const s = at / 1000;
    const out = Math.min(10, -30 + 1.4 * Math.max(0, s - 20));                  // walks out from t = 20 s and stands 10 m outside
    c.gps({ valid: true, lat: NORTH_EDGE + (out + r.g()) / M_PER_DEG, lng: 51.157 + r.g() / M_PER_DEG_LON, accuracy: 5, speedKmh: s > 20 && s < 48 ? 5 : 0, fixMs: at, epochId: 1 + ++epochN }, at, true);
  };
  let now = 0, played = 0, discarded = 0;
  while (now <= seconds * 1000) {
    while (nextEpoch <= now) { feed(nextEpoch); nextEpoch += 1000; }
    const why = c.due(now);
    if (why === WakeReason.NONE) { now += 100; continue; }
    jest.setSystemTime(T0 + now + Math.floor(requestMs / 2));
    const out = await c.send(now, why, requestMs);
    while (nextEpoch <= now + requestMs) { feed(nextEpoch); nextEpoch += 1000; }
    c.finish(now + requestMs, out);
    now += requestMs;
    if (out.cue?.wanted) { if (out.cue.sound || out.cue.vibrate) played++; else discarded++; }
  }
  jest.useRealTimers();
  return { played, discarded, recorded: env.recorded.filter((x) => x.level === 'SOUND').length, limitAlerts: env.limitAlerts.length };
}

describe('B2: slow POST and the daily limit', () => {
  for (const ms of [2500, 6000]) {
    it(`POST ${ms} ms, limit 20/day, 5 min: the limit is not used up by discarded cues${ms < 3500 ? ', real cues still play' : ' (a POST this slow is a KNOWN limit of the collar gate: cues are dropped, see device-code-protocol.md)'}`, async () => {
      const r = await slowRun(ms, 300, 20);
      // eslint-disable-next-line no-console
      console.log(`[slow] POST ${ms} ms: recorded SOUND ${r.recorded}, played ${r.played}, discarded ${r.discarded}, limit alerts ${r.limitAlerts}`);
      expect(r.limitAlerts).toBe(0);
      expect(r.recorded).toBeLessThanOrEqual(8);                              // ordinary cues only (RED every 60 s, ORANGE/YELLOW on the way)
      if (ms < 3500) expect(r.played).toBeGreaterThanOrEqual(1);
      else expect(r.discarded).toBeGreaterThan(0);                           // honest: at 6 s the gate drops them, the server did not count them against the limit
    }, 120_000);
  }
});
