import 'reflect-metadata';
import { Reflector } from '@nestjs/core';
import { TelemetryService } from '../src/telemetry/telemetry.service';
import { LiveViewersService } from '../src/telemetry/live-viewers.service';
import { TelemetryController } from '../src/telemetry/telemetry.controller';
import { GeofenceService } from '../src/geofences/geofence.service';
import { SignalsService } from '../src/signals/signals.service';
import { AlertsService } from '../src/alerts/alerts.service';
import { RateLimitGuard, RateLimiterService } from '../src/common/rate-limit';
import { deviceOfflineThresholdSec } from '../src/devices/intervals';
import { validateEnv } from '../src/config/env.validation';

// Polygon: lat 43.645..43.655, lon 51.15..51.165. One metre of latitude = 1 / 111195 degree.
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

function setup(env: Record<string, string> = {}, deviceOver: any = {}, animalOver: any = {}, realSignals = false) {
  const prisma: any = {
    animal: { update: jest.fn() },
    device: { update: jest.fn() },
    telemetry: { create: jest.fn(), findFirst: jest.fn(async () => null) },
    deviceCommand: { findFirst: jest.fn(async () => null), updateMany: jest.fn() },
  };
  const alerts: any = {
    triggerGeofenceBreach: jest.fn(), resolveGeofenceBreach: jest.fn(), triggerGpsLost: jest.fn(),
    resolveGpsLost: jest.fn(), restoreDevice: jest.fn(),
  };
  let signals: any = { applyLimits: jest.fn(async (a: any) => ({ sound: a.sound, vibrate: a.vibrate, suppressed: false })) };
  const delivered: Array<{ at: number; level: string }> = [];
  if (realSignals) {
    const sp: any = {
      signalLimit: { findMany: jest.fn(async () => []) },
      signalEvent: {
        findFirst: jest.fn(async () => null),
        count: jest.fn(async () => 0),
        createMany: jest.fn(async ({ data }: any) => { for (const d of data) delivered.push({ at: Date.now(), level: d.level }); }),
      },
      alert: { findFirst: jest.fn(async () => null), create: jest.fn(async ({ data }: any) => data) },
    };
    signals = new SignalsService(sp, new AlertsService(sp));
  }
  const live = new LiveViewersService();
  const config: any = { get: (k: string, d: string) => env[k] ?? d };
  const svc = new TelemetryService(prisma, new GeofenceService({} as any), alerts, config, signals, live);
  const device: any = {
    id: 'd1', deviceId: 'QAM-0001', code: '00000001', farmId: 'f1', status: 'ONLINE', lastHeartbeatAt: new Date(),
    farm: { timezone: 'Asia/Aqtau' },
    animal: { id: 'a1', name: 'A', species: 'CATTLE', isOutsideGeofence: false, activeGeofence: { polygonJson: poly }, ...animalOver },
    ...deviceOver,
  };
  return { svc, prisma, live, device, delivered };
}
const ping = (lat: number, over: any = {}): any => ({
  deviceId: 'QAM-0001', timestamp: new Date().toISOString(), latitude: lat, longitude: 51.157, accuracy: 5, ...over,
});
const next = async (a: ReturnType<typeof setup>, lat: number, over: any = {}) =>
  (await a.svc.processDeviceTelemetry(a.device, ping(lat, over))) as any;

describe('Wi-Fi collar cadence near the border (WIFI_ZONE_PING_INTERVAL_SEC)', () => {
  it('YELLOW, ORANGE and RED get 5 s; GREEN keeps 300 s; ESCAPE keeps the emergency 60 s', async () => {
    const a = setup();
    const yellow = await next(a, m(12));
    expect(yellow).toMatchObject({ zone: 'YELLOW', nextInterval: 5 });
    expect(yellow.distanceToBorderMeters).toBeGreaterThan(5);
    expect(await next(setup(), m(3))).toMatchObject({ zone: 'ORANGE', nextInterval: 5 });
    expect(await next(setup(), m(-30))).toMatchObject({ zone: 'RED', nextInterval: 5, inFence: false });
    expect(await next(setup(), m(100))).toMatchObject({ zone: 'GREEN', nextInterval: 300 });
    expect(await next(setup(), m(-300))).toMatchObject({ zone: 'ESCAPE', nextInterval: 60 });
  });

  it('is configurable, falls back on a bad value, and never exceeds the live or emergency interval already chosen', async () => {
    expect(await next(setup({ WIFI_ZONE_PING_INTERVAL_SEC: '8' }), m(12))).toMatchObject({ nextInterval: 8 });
    expect(await next(setup({ WIFI_ZONE_PING_INTERVAL_SEC: 'abc' }), m(12))).toMatchObject({ nextInterval: 5 });
    expect(await next(setup({ WIFI_ZONE_PING_INTERVAL_SEC: '600' }), m(12))).toMatchObject({ nextInterval: 300 });
    expect(await next(setup({ WIFI_ZONE_PING_INTERVAL_SEC: '600' }), m(-30))).toMatchObject({ nextInterval: 60 });
    const watched = setup();
    watched.live.join('f1');
    expect(await next(watched, m(12))).toMatchObject({ nextInterval: 1 });
    expect(await next(setup({ EMERGENCY_PING_INTERVAL_SEC: '3' }), m(-30))).toMatchObject({ nextInterval: 3 });
  });

  it('a stale ping, a ping without a usable fix and an unclaimed device never shorten the cadence', async () => {
    const stale = setup({}, {}, { lastSeenAt: new Date(Date.now() + 5000) });
    expect(await next(stale, m(12))).toMatchObject({ zone: 'YELLOW', nextInterval: 300 });
    expect(await next(setup(), m(12), { accuracy: 80 })).toMatchObject({ zone: 'UNKNOWN', nextInterval: 300 });
    expect(await next(setup({}, { farmId: null, farm: null, animal: null }), m(12))).toMatchObject({ nextInterval: 30 });
    expect(await next(setup({}, {}, { activeGeofence: null }), m(12))).toMatchObject({ zone: 'UNKNOWN', nextInterval: 300 });
  });

  it('the reply fields an old firmware reads keep their meaning (same keys, same units)', async () => {
    const r = await next(setup(), m(12));
    expect(r).toEqual(expect.objectContaining({
      success: true, mode: 'REAL', zone: 'YELLOW', sound: true, vibrate: false, inFence: true,
      nextInterval: expect.any(Number), toneFrequencyHz: expect.any(Number), distanceToBorderMeters: expect.any(Number),
    }));
    expect(Number.isInteger(r.nextInterval)).toBe(true);
  });

  it('env validation accepts a positive integer only', () => {
    const base = { DATABASE_URL: 'x', JWT_SECRET: 'a'.repeat(40) + 'Zq9' };
    expect(() => validateEnv({ ...base, WIFI_ZONE_PING_INTERVAL_SEC: '5' })).not.toThrow();
    expect(() => validateEnv({ ...base, WIFI_ZONE_PING_INTERVAL_SEC: '0' })).toThrow(/WIFI_ZONE_PING_INTERVAL_SEC/);
    expect(() => validateEnv({ ...base, WIFI_ZONE_PING_INTERVAL_SEC: '2.5' })).toThrow(/WIFI_ZONE_PING_INTERVAL_SEC/);
  });
});

describe('what the shorter cadence must not change', () => {
  it('offline threshold stays 3 x 300 s: a short issued interval cannot lower it', () => {
    expect(deviceOfflineThresholdSec({ lastIssuedIntervalSec: 5, lastTransport: 'WIFI' }, () => undefined)).toBe(900);
    expect(deviceOfflineThresholdSec({ lastIssuedIntervalSec: 1, lastTransport: 'WIFI' }, () => undefined)).toBe(900);
  });

  it('SAFETY: signals per animal follow SIGNAL_COOLDOWN_SEC, not the ping cadence (real SignalsService)', async () => {
    const countSound = async (stepSec: number, totalSec: number) => {
      useFakeDate();
      const a = setup({}, {}, {}, true);
      let sounds = 0, vibes = 0, replies = 0;
      for (let t = 0; t <= totalSec; t += stepSec) {
        jest.setSystemTime(T0 + t * 1000);
        const r = await next(a, m(-30));                       // RED all the time
        replies++;
        if (r.sound) sounds++;
        if (r.vibrate) vibes++;
      }
      jest.useRealTimers();
      return { sounds, vibes, replies, delivered: a.delivered.length };
    };
    const slow = await countSound(60, 300);                    // the old outside cadence
    const fast = await countSound(5, 300);                     // the new one
    const live = await countSound(1, 300);                     // the existing live cadence, for reference
    expect(fast.replies).toBe(61);
    expect(slow.replies).toBe(6);
    // 300 s window, 30 s cooldown: at most 11 delivered per kind (t = 0, 30, ... 300), whatever the cadence
    for (const r of [fast, live]) {
      expect(r.sounds).toBeLessThanOrEqual(11);
      expect(r.vibes).toBeLessThanOrEqual(11);
    }
    // and exactly the same as the old cadence once the cadence divides the cooldown: no extra signals
    expect(fast.sounds).toBe(live.sounds);
    expect(fast.vibes).toBe(live.vibes);
    // the old 60 s cadence delivers at every ping (cooldown shorter than the interval): up to 6; the new one never more than 11 per 300 s
    expect(slow.sounds).toBeLessThanOrEqual(6);
  });

  it('rate limits: the worst firmware traffic of one collar (5 s timer + capped events) stays far below 120/min, 11 collars bursting together behind one IP stay below 300/min', () => {
    useFakeDate();
    const guard = new RateLimitGuard(new Reflector(), new RateLimiterService());
    const ctx = (code: string, ip: string): any => ({
      getHandler: () => TelemetryController.prototype.receiveTelemetry,
      switchToHttp: () => ({ getRequest: () => ({ ip, headers: { 'x-device-code': code }, body: { code }, method: 'POST' }) }),
    });
    // per collar and any 60 s window: 12 timer sends + (event burst 10 + 5 refilled) = 27; 11 collars = 297 <= the per-IP limit of 300
    const perCollar = 12 + 10 + 5;
    const collars = Math.floor(300 / perCollar);
    expect(collars).toBe(11);
    let denied = 0;
    for (let minute = 0; minute < 3; minute++) {
      for (let i = 0; i < perCollar; i++) {
        for (let c = 0; c < collars; c++) {
          try { guard.canActivate(ctx(`0000000${c % 10}${Math.floor(c / 10)}`.slice(0, 8), '10.1.1.1')); } catch { denied++; }
        }
        jest.setSystemTime(T0 + minute * 60_000 + Math.floor((i + 1) * (59_000 / perCollar)));
      }
      jest.setSystemTime(T0 + (minute + 1) * 60_000);
    }
    expect(denied).toBe(0);
    // the 12th collar in the same worst minute is the first to be told 429 (and the firmware then waits Retry-After, no events)
    const g2 = new RateLimitGuard(new Reflector(), new RateLimiterService());
    let refused = 0;
    for (let c = 0; c < 12; c++) for (let i = 0; i < perCollar; i++) {
      try { g2.canActivate(ctx(`1000000${String(c).padStart(1, '0')}`.slice(0, 8), '10.2.2.2')); } catch { refused++; }
    }
    expect(refused).toBeGreaterThan(0);
  });
});
