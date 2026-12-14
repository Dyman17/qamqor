import 'reflect-metadata';
import { TelemetryService } from '../src/telemetry/telemetry.service';
import { LiveViewersService } from '../src/telemetry/live-viewers.service';
import { GeofenceService } from '../src/geofences/geofence.service';
import { SignalsService } from '../src/signals/signals.service';
import { AlertsService } from '../src/alerts/alerts.service';

// Review round 2: the 5 s Wi-Fi cadence must not multiply the stimuli an animal receives, the duplicate of a lost reply gets the
// cadence of the current zone, a crowded farm stretches the near-border cadence, and a manual point is not a reference.
const poly = {
  type: 'Polygon',
  coordinates: [[[51.15, 43.645], [51.165, 43.645], [51.165, 43.655], [51.15, 43.655], [51.15, 43.645]]],
};
const NORTH_EDGE = 43.655;
const m = (metresInside: number) => NORTH_EDGE - metresInside / 111195; // negative = outside
const T0 = Date.UTC(2026, 11, 14, 8, 0, 0);

function useFakeDate(at = T0) {
  jest.useFakeTimers({
    now: at,
    doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
  });
}
afterEach(() => jest.useRealTimers());

function setup(env: Record<string, string> = {}, deviceOver: any = {}, animalOver: any = {}, farmCollars = 1) {
  const prisma: any = {
    animal: { update: jest.fn() },
    device: { update: jest.fn() },
    telemetry: { create: jest.fn(), findFirst: jest.fn(async () => null) },
    deviceCommand: { findFirst: jest.fn(async () => null), updateMany: jest.fn() },
  };
  const alerts: any = { triggerGeofenceBreach: jest.fn(), resolveGeofenceBreach: jest.fn(), triggerGpsLost: jest.fn(), resolveGpsLost: jest.fn(), restoreDevice: jest.fn() };
  const delivered: Array<{ at: number; level: string }> = [];
  const sp: any = {
    signalLimit: { findMany: jest.fn(async () => []) },
    signalEvent: {
      findFirst: jest.fn(async () => null), count: jest.fn(async () => 0),
      createMany: jest.fn(async ({ data }: any) => { for (const d of data) delivered.push({ at: Date.now(), level: d.level }); }),
    },
    alert: { findFirst: jest.fn(async () => null), create: jest.fn(async ({ data }: any) => data) },
  };
  const signals = new SignalsService(sp, new AlertsService(sp));
  const live = new LiveViewersService();
  const config: any = { get: (k: string, d: string) => env[k] ?? d };
  const svc = new TelemetryService(prisma, new GeofenceService({} as any), alerts, config, signals, live);
  const mk = (i: number): any => ({
    id: `d${i}`, deviceId: `QAM-${String(i).padStart(4, '0')}`, code: String(i).padStart(8, '0'), farmId: 'f1', status: 'ONLINE', lastHeartbeatAt: new Date(),
    farm: { timezone: 'Asia/Aqtau' },
    animal: { id: `a${i}`, name: `A${i}`, species: 'CATTLE', isOutsideGeofence: false, activeGeofence: { polygonJson: poly }, ...animalOver },
    ...deviceOver,
  });
  const devices = Array.from({ length: farmCollars }, (_, i) => mk(i + 1));
  return { svc, prisma, live, device: devices[0], devices, delivered };
}
const ping = (dev: any, lat: number, over: any = {}): any => ({
  deviceId: dev.deviceId, timestamp: new Date().toISOString(), latitude: lat, longitude: 51.157, accuracy: 5, ...over,
});
const send = async (a: ReturnType<typeof setup>, lat: number, over: any = {}, dev: any = a.device) =>
  (await a.svc.processDeviceTelemetry(dev, ping(dev, lat, over))) as any;

type Path = (tSec: number) => number; // metres inside (negative = outside)
/** The animal follows `path`; the collar pings after every reply at the interval the server asked (virtual time). */
async function walk(env: Record<string, string>, path: Path, totalSec: number, liveFrom?: number) {
  useFakeDate();
  const a = setup(env);
  let t = 0, pings = 0, sounds = 0, vibes = 0;
  while (t <= totalSec) {
    jest.setSystemTime(T0 + t * 1000);
    if (liveFrom !== undefined && t >= liveFrom) a.live.join('f1');
    const r = await send(a, m(path(t)));
    pings++;
    if (r.sound) sounds++;
    if (r.vibrate) vibes++;
    t += Math.max(1, r.nextInterval);
  }
  jest.useRealTimers();
  return { pings, sounds, vibes, cues: sounds + vibes, delivered: a.delivered.length };
}

describe('SAFETY: stimuli of the Wi-Fi collar, asserted directly against the dwell / escalation / cooldown / per-kind rules', () => {
  const HOUR = 3600;
  const osc = (period: number, a: number, b: number, phase = 0): Path => (t) => (Math.floor((t + phase) / period) % 2 ? a : b);
  // The rule (not a count of what the old cadence happened to deliver): a cue of a zone is allowed when the last cue of THAT zone is older than its
  // window (RED 60 s, YELLOW 300 s, ORANGE 300 s); sound and vibration are limited per kind, ESCAPE is silent. Nothing else matters (no dwell, no
  // episode rank). So an upper bound per trajectory follows from the zones it visits: sum over zones of (1 + HOUR / window).
  const cases: Array<[string, Path, number, number, number | undefined]> = [
    // [name, path, max sounds, min sounds, live view from]
    ['dwell in RED (30 m outside)', () => -30, 1 + HOUR / 60, 55, undefined],
    ['dwell in ORANGE (3 m inside)', () => 3, 1 + HOUR / 300, 11, undefined],
    ['dwell in YELLOW (12 m inside)', () => 12, 1 + HOUR / 300, 11, undefined],
    ['ORANGE with a map open (live viewing) from 600 s', () => 3, 1 + HOUR / 300, 11, 600],
    // YELLOW and ORANGE each have their own clock: an oscillation between them gives at most one cue per zone per 300 s
    ['oscillation YELLOW <-> ORANGE every 30 s (starts in ORANGE)', osc(30, 12, 3, 0), 2 * (1 + HOUR / 300), 12, undefined],
    ['oscillation YELLOW <-> ORANGE every 30 s (starts in YELLOW)', osc(30, 3, 12, 0), 2 * (1 + HOUR / 300), 12, undefined],
    ['oscillation inside(3 m) <-> outside(30 m) every 30 s (starts inside)', osc(30, -30, 3, 0), 2 + HOUR / 60 + HOUR / 300, 55, undefined],
    ['oscillation inside(3 m) <-> outside(30 m) every 30 s (starts outside)', osc(30, 3, -30, 0), 2 + HOUR / 60 + HOUR / 300, 55, undefined],
    ['oscillation YELLOW <-> ORANGE every 7 s', osc(7, 12, 3), 2 * (1 + HOUR / 300), 12, undefined],
    ['oscillation YELLOW <-> ORANGE every 90 s', osc(90, 12, 3), 2 * (1 + HOUR / 300), 12, undefined],
    // 30 s halves between inside and outside: the ceiling is one RED cue per 60 s plus one ORANGE per 300 s (the animal is never starved of its RED cue)
    // 90 s halves: every RED entry is 90 s after the last RED cue, so each one cues: 40 in an hour
    ['oscillation inside(3 m) <-> outside(30 m) every 90 s', osc(90, -30, 3), 2 + HOUR / 90 + HOUR / 300, 40, undefined],
    ['oscillation GREEN <-> YELLOW every 20 s', osc(20, 12, 100), 1 + HOUR / 300, 11, undefined],
    ['drift across all zones and back (30 min period)', (t) => { const u = t % 1800; return u < 900 ? 100 - (u * 200) / 900 : -100 + ((u - 900) * 200) / 900; }, 2 * (3 + 900 / 60), 10, undefined],
  ];
  for (const [name, path, maxSounds, minSounds, liveFrom] of cases) {
    it(`${name}: within the dwell / escalation bound`, async () => {
      const r = await walk({}, path, HOUR, liveFrom);
      // eslint-disable-next-line no-console
      console.log(`[signals] ${name} | ${r.sounds} sounds / ${r.vibes} vibrations in ${HOUR} s (bound ${minSounds}..${maxSounds}) | pings ${r.pings}`);
      expect(r.sounds).toBeLessThanOrEqual(maxSounds);
      expect(r.vibes).toBeLessThanOrEqual(maxSounds);
      expect(r.sounds).toBeGreaterThanOrEqual(minSounds);
    });
  }

  it('consecutive repeats are at least the dwell interval apart (RED 60 s, YELLOW / ORANGE 300 s) and never faster than the per-kind cooldown', async () => {
    for (const [inside, minGap] of [[-30, 60], [3, 300], [12, 300]] as const) {
      useFakeDate();
      const a = setup();
      const at: number[] = [];
      for (let t = 0; t <= 1800;) {
        jest.setSystemTime(T0 + t * 1000);
        const r = await send(a, m(inside));
        if (r.sound) at.push(t);
        t += Math.max(1, r.nextInterval);
      }
      jest.useRealTimers();
      expect(at.length).toBeGreaterThan(1);
      for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThanOrEqual(minGap);
    }
  });

  it('the first cue on entering a worse zone is immediate (inside the repeat interval); each zone then repeats by its own clock', async () => {
    useFakeDate();
    const a = setup();
    const at = async (t: number, inside: number) => { jest.setSystemTime(T0 + t * 1000); return send(a, m(inside)); };
    expect((await at(0, 12)).sound).toBe(true);                    // YELLOW: sound
    const orange = await at(5, 3);                                  // 5 s later ORANGE: worse zone, immediate (sound + vibration)
    expect(orange.sound && orange.vibrate).toBe(true);
    const red = await at(10, -30);                                  // RED: worse still
    expect(red.sound && red.vibrate).toBe(true);
    const again = await at(15, -30);                                // the same zone again: not repeated
    expect(again.sound || again.vibrate).toBe(false);
    const jitter = await at(20, 3);                                 // back to ORANGE: its last cue was 15 s ago
    expect(jitter.sound || jitter.vibrate).toBe(false);
    for (let t = 25; t < 70; t += 5) expect((await at(t, -30)).sound).toBe(false);   // RED: 60 s from ITS last cue (t = 10), whatever happened in between
    expect((await at(70, -30)).sound).toBe(true);
    jest.useRealTimers();
  });

  it('an unreliable fix or a short return inside neither delays nor re-fires a cue: each zone is paced by its own last cue only', async () => {
    useFakeDate();
    const a = setup();
    const at = async (t: number, lat: number, over: any = {}) => { jest.setSystemTime(T0 + t * 1000); return send(a, lat, over); };
    expect((await at(0, m(-30))).sound).toBe(true);                // RED: first cue
    for (let t = 5; t <= 25; t += 5) await at(t, m(-30));
    const poor = await at(30, m(-30), { accuracy: 80 });          // UNKNOWN (low accuracy): no cue
    expect(poor).toMatchObject({ zone: 'UNKNOWN', sound: false });
    for (let t = 35; t < 59; t += 5) expect((await at(t, m(-30))).sound).toBe(false);
    expect((await at(60, m(-30))).sound).toBe(true);              // 60 s after the last RED cue
    for (let t = 65; t <= 90; t += 5) await at(t, m(100));         // a short return into GREEN
    expect((await at(95, m(-30))).sound).toBe(false);             // 35 s after the last RED cue: held back
    expect((await at(120, m(-30))).sound).toBe(true);             // 60 s: allowed again
    jest.useRealTimers();
  });

  it('REARM end to end: escape, return, 15 minutes inside, second escape gives a cue (the collar follows the cadence the server asks)', async () => {
    useFakeDate();
    const a = setup();
    // path: 0..100 s outside (RED), then inside at 100 m (GREEN) until 1000 s, then outside again
    const path: Path = (t) => (t < 100 ? -30 : t < 1000 ? 100 : -30);
    const log: Array<{ t: number; zone: string; sound: boolean; next: number }> = [];
    let t = 0;
    while (t <= 1100) {
      jest.setSystemTime(T0 + t * 1000);
      const r = await send(a, m(path(t)));
      log.push({ t, zone: r.zone, sound: !!r.sound, next: r.nextInterval });
      t += Math.max(1, r.nextInterval);
    }
    jest.useRealTimers();
    expect(log[0]).toMatchObject({ zone: 'RED', sound: true });
    const green = log.filter((x) => x.t >= 100 && x.t < 1000);
    expect(green.every((x) => x.next === 300)).toBe(true);           // nothing asks for frequent GREEN samples any more
    const second = log.filter((x) => x.t >= 1000 && x.zone === 'RED');
    expect(second.length).toBeGreaterThan(0);
    expect(second[0].sound).toBe(true);                              // the first sample of the second escape cues
  });

  it('the reply tells the collar how far the animal may move from the SUBMITTED position before the cue policy changes (cueSlackM) and the ESCAPE speed', async () => {
    useFakeDate();
    const a = setup();
    const at = async (t: number, inside: number, over: any = {}) => { jest.setSystemTime(T0 + t * 1000); return send(a, m(inside), over); };
    const r1 = await at(0, -1);                                      // RED 1 m outside: the border is 1 m away
    expect(r1).toMatchObject({ zone: 'RED', cueEscapeKmh: 15 });
    expect(r1.cueSlackM).toBeCloseTo(0.9, 1);
    const r99 = await at(10, -99);                                   // RED 99 m: the ESCAPE line (100 m) is 1 m away
    expect(r99.cueSlackM).toBeCloseTo(0.9, 1);
    const r50 = await at(20, -50);
    expect(r50.cueSlackM).toBeCloseTo(49.9, 1);                      // nearest of 50 (back inside) and 50 (to ESCAPE)
    const y12 = await at(30, 12);                                    // YELLOW 12 m: the ORANGE line is 7 m away, the GREEN line 8 m
    expect(y12.cueSlackM).toBeCloseTo(6.9, 1);
    expect(y12.cueEscapeKmh).toBeUndefined();
    const o3 = await at(40, 3);                                      // ORANGE 3 m: the border (3) and the ORANGE/YELLOW line (2)
    expect(o3.cueSlackM).toBeCloseTo(1.9, 1);
    const g = await at(50, 100);
    expect(g.cueSlackM).toBeUndefined();                             // no cue in GREEN, no field
    const esc = await at(60, -300);
    expect(esc).toMatchObject({ zone: 'ESCAPE' });
    expect(esc.cueSlackM).toBeUndefined();
    const manual = await at(70, -30, { accuracy: 80 });             // UNKNOWN
    expect(manual.cueSlackM).toBeUndefined();
    jest.useRealTimers();
  });

  it('cueRetry: after the collar DISCARDED a cue the next accepted sample asks for it again at once; a plain sample is still held back', async () => {
    useFakeDate();
    const a = setup();
    const at = async (t: number, inside: number, over: any = {}) => { jest.setSystemTime(T0 + t * 1000); return send(a, m(inside), over); };
    expect((await at(0, -30)).sound).toBe(true);                    // the cue the collar then discarded
    const plain = await at(2, -30);
    expect(plain.sound || plain.vibrate).toBe(false);               // without the flag: held back for the repeat interval (60 s in RED)
    const retry = await at(4, -30, { cueRetry: true });
    expect(retry.sound && retry.vibrate).toBe(true);               // with it: immediately, no cooldown
    const again = await at(6, -30);
    expect(again.sound || again.vibrate).toBe(false);               // and the retry is a cue like any other: the repeat clock restarts from it
    const green = await at(8, 100, { cueRetry: true });
    expect(green.sound || green.vibrate).toBe(false);               // GREEN has no cue to retry
    jest.useRealTimers();
  });

  it('a data gap does not delay a cue: 300 s after the last YELLOW cue the first sample cues, whatever happened in between', async () => {
    useFakeDate();
    const a = setup();
    const at = async (t: number, inside: number) => { jest.setSystemTime(T0 + t * 1000); return send(a, m(inside)); };
    expect((await at(0, 12)).sound).toBe(true);                    // YELLOW first cue
    expect((await at(120, 12)).sound).toBe(false);
    expect((await at(301, 12)).sound).toBe(true);                  // 300 s passed with no samples in between: the level is quiet, it cues
    expect((await at(310, 12)).sound).toBe(false);
    jest.useRealTimers();
  });

  it('YELLOW / ORANGE repeat no sooner than 300 s (proven dwell); ESCAPE stays silent; env 0 restores the old cooldown only', async () => {
    useFakeDate();
    const a = setup();
    const at = async (t: number, inside: number) => { jest.setSystemTime(T0 + t * 1000); return send(a, m(inside)); };
    expect((await at(0, 12)).sound).toBe(true);
    for (let t = 5; t < 300; t += 5) expect((await at(t, 12)).sound).toBe(false);
    expect((await at(301, 12)).sound).toBe(true);
    expect(await at(305, -300)).toMatchObject({ zone: 'ESCAPE', sound: false, vibrate: false });
    jest.useRealTimers();
    useFakeDate();
    const legacy = setup({ WIFI_SIGNAL_REPEAT_YELLOW_ORANGE_SEC: '0', WIFI_SIGNAL_REPEAT_RED_SEC: '0' });
    const l = async (t: number, inside: number) => { jest.setSystemTime(T0 + t * 1000); return send(legacy, m(inside)); };
    expect((await l(0, 12)).sound).toBe(true);
    expect((await l(31, 12)).sound).toBe(true);                     // only SIGNAL_COOLDOWN_SEC (30 s) applies
  });
});

describe('a retried ping (lost reply) gets the cadence of the current zone and no repeated signal', () => {
  it('the duplicate of a YELLOW / ORANGE / RED ping is answered with 5 s, signals nothing, and a stale one far from the border stays 300 s', async () => {
    useFakeDate();
    const a = setup();
    const body = ping(a.device, m(3));
    const first = (await a.svc.processDeviceTelemetry(a.device, body)) as any;
    expect(first).toMatchObject({ zone: 'ORANGE', nextInterval: 5, sound: true, vibrate: true });
    a.prisma.telemetry.findFirst = jest.fn(async () => ({ id: 'x' }));          // the same (device, timestamp) is already stored
    const retry = (await a.svc.processDeviceTelemetry(a.device, body)) as any;
    expect(retry.nextInterval).toBe(5);                                          // before: 300
    expect(retry.sound || retry.vibrate).toBe(false);
    // a retry of a GREEN ping far inside keeps the normal cadence
    const b = setup();
    const g = ping(b.device, m(100));
    await b.svc.processDeviceTelemetry(b.device, g);
    b.prisma.telemetry.findFirst = jest.fn(async () => ({ id: 'x' }));
    expect(((await b.svc.processDeviceTelemetry(b.device, g)) as any).nextInterval).toBe(300);
    jest.useRealTimers();
  });
});

describe('a crowded farm stretches the near-border cadence (one shared IP: 300 requests / min)', () => {
  const stretched = async (n: number, env: Record<string, string> = {}) => {
    useFakeDate();
    const a = setup(env, {}, {}, n);
    let last: any;
    for (const dev of a.devices) last = await send(a, m(12), {}, dev);      // every collar of the farm is near the border
    jest.useRealTimers();
    return last;
  };
  it('interval = max(5, ceil(n * 60 / 160)) for 1, 18, 31 and 60 collars, and the reply says what the collar must not undercut', async () => {
    const expected: Array<[number, number]> = [[1, 5], [18, 7], [31, 12], [60, 23]];
    for (const [n, sec] of expected) {
      const r = await stretched(n);
      expect(r.nextInterval).toBe(sec);
      expect(r.nearBorderIntervalSec).toBe(sec > 5 ? sec : undefined);   // announced only when stretched: a lone collar gets the old body
    }
  });
  it('the budget is configurable and a lone collar is unchanged', async () => {
    expect((await stretched(60, { WIFI_NEAR_BORDER_BUDGET_PER_MIN: '100' })).nextInterval).toBe(36);
    expect((await stretched(1)).nextInterval).toBe(5);
  });
});

describe('a manual position is not a geometric reference', () => {
  it('a GPS_MANUAL reply is marked so the collar plain-polls', async () => {
    useFakeDate();
    const a = setup({}, { controlMode: 'GPS_MANUAL', manualLatitude: m(12), manualLongitude: 51.157, controlModeSince: new Date(), manualPositionAt: new Date(), controlActivityAt: new Date() });
    const r = await send(a, m(100));                       // the collar itself is far inside; the operator's dragged point is near the border
    expect(r.controlMode).toBe('GPS_MANUAL');              // the firmware reads this and never uses the distance of such a reply as a reference
    expect(r.nearBorderIntervalSec).toBeUndefined();       // and no near-border cadence is issued for it
    expect(r.nextInterval).toBe(300);
    jest.useRealTimers();
  });
});

describe('capability flag, position-accepted flag, accepted-but-unstored retry', () => {
  it('every Wi-Fi / legacy reply carries wifiPolicyVersion 2', async () => {
    useFakeDate();
    const a = setup();
    expect((await send(a, m(100))).wifiPolicyVersion).toBe(2);
    jest.useRealTimers();
  });

  it('a stale packet is "received but not accepted" (positionAccepted false); a fresh one and a duplicate are accepted', async () => {
    useFakeDate();
    const a = setup();
    const fresh = await send(a, m(100));
    expect(fresh.positionAccepted).toBe(true);
    a.device.animal.lastSeenAt = new Date(Date.now() + 60_000);                  // the server already holds a NEWER position
    const stale = await send(a, m(100));
    expect(stale.positionAccepted).toBe(false);
    expect(stale.sound || stale.vibrate).toBe(false);
    const b = setup();
    const body = ping(b.device, m(100));
    await b.svc.processDeviceTelemetry(b.device, body);
    b.prisma.telemetry.findFirst = jest.fn(async () => ({ id: 'x' }));
    expect(((await b.svc.processDeviceTelemetry(b.device, body)) as any).positionAccepted).toBe(true);
    jest.useRealTimers();
  });

  it('the retry of an ACCEPTED packet whose row was not stored (throttled history) gets the cadence of the current zone, not 300 s, and signals nothing', async () => {
    useFakeDate();
    const a = setup({ TELEMETRY_STORE_MIN_SEC: '600' });
    const body = ping(a.device, m(3));                                            // ORANGE
    const first = (await a.svc.processDeviceTelemetry(a.device, body)) as any;
    expect(first).toMatchObject({ zone: 'ORANGE', nextInterval: 5 });
    // a second packet 5 s later is accepted but NOT stored (history throttled): the animal now carries its timestamp; its reply is lost and it is retried
    jest.setSystemTime(T0 + 5000);
    const second = ping(a.device, m(3), { timestamp: new Date(T0 + 5000).toISOString() });
    await a.svc.processDeviceTelemetry(a.device, second);
    expect(a.prisma.telemetry.create).toHaveBeenCalledTimes(1);                   // only the first was stored
    a.device.animal.lastSeenAt = new Date(second.timestamp);                      // what the real update did
    const retry = (await a.svc.processDeviceTelemetry(a.device, second)) as any;
    expect(retry.nextInterval).toBe(5);                                           // before the fix: 300
    expect(retry.positionAccepted).toBe(true);
    expect(retry.sound || retry.vibrate).toBe(false);
    jest.useRealTimers();
  });

  it('farm budget: 160 ordinary + 40 priority; the stretch counts collars that really send fast (GREEN ones on the protective timer too) and is announced with its priority share', async () => {
    useFakeDate();
    const a = setup({}, {}, {}, 31);
    let last: any;
    for (let round = 0; round < 3; round++) {                                      // every collar pings every 5 s from 30 m inside (GREEN, protective timer)
      for (const dev of a.devices) { jest.setSystemTime(T0 + round * 5000); last = await send(a, m(30), { accuracy: 10 }, dev); }
    }
    expect(last).toMatchObject({ zone: 'GREEN', nextInterval: 300, nearBorderIntervalSec: 12, nearBorderPriorityIntervalSec: 47 });
    jest.useRealTimers();
  });
});
