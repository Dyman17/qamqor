import 'reflect-metadata';
import { AlertsService } from '../src/alerts/alerts.service';
import { CollarConfigService } from '../src/collar-config/collar-config.service';
import { DeviceCommandsService } from '../src/devices/device-commands.service';
import { GeofenceService } from '../src/geofences/geofence.service';
import { SignalsService } from '../src/signals/signals.service';
import { LiveViewersService } from '../src/telemetry/live-viewers.service';
import { TelemetryService } from '../src/telemetry/telemetry.service';
import { FakePrisma } from './helpers/fake-prisma';

// Review item K: database load of a Wi-Fi collar standing at the fence, measured on the in-memory FakePrisma (never a real database).
// What is counted: every model operation of the service for one request (the harness issues the device lookup of DeviceAuthGuard itself, and it is counted), and the rows written per day, extrapolated from a measured stretch. FakePrisma counts operations, not their cost.
const SQUARE = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.165, 43.645], [51.165, 43.655], [51.15, 43.655], [51.15, 43.645]]] };
const T0 = Date.UTC(2026, 11, 14, 8, 0, 0);
const M_PER_DEG = 111195;

function countModelCalls(prisma: FakePrisma, bucket: Map<string, number>) {
  for (const t of Object.keys(prisma.tables)) {
    const model = (prisma as any)[t];
    for (const k of Object.keys(model)) {
      if (typeof model[k] !== 'function') continue;
      const orig = model[k].bind(model);
      model[k] = (...a: any[]) => { bucket.set(`${t}.${k}`, (bucket.get(`${t}.${k}`) ?? 0) + 1); return orig(...a); };
    }
  }
}

async function measure(collars: number, insideM: number, seconds: number) {
  jest.useFakeTimers({ now: T0, doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  const prisma = new FakePrisma();
  const config: any = { get: (k: string, d?: any) => d };
  const alerts = new AlertsService(prisma as any);
  const signals = new SignalsService(prisma as any, alerts);
  const svc = new TelemetryService(prisma as any, new GeofenceService(prisma as any), alerts, config, signals, new LiveViewersService(), new CollarConfigService(prisma as any, config), new DeviceCommandsService(prisma as any));
  const farm = await prisma.farm.create({ data: { name: 'F', ownerId: 'o' } });
  const fence = await prisma.geofence.create({ data: { farmId: farm.id, name: 'pen', polygonJson: SQUARE } });
  const devices: any[] = [];
  for (let i = 0; i < collars; i++) {
    const animal = await prisma.animal.create({ data: { farmId: farm.id, name: `C${i}`, tagNumber: `T${i}`, species: 'CATTLE', activeGeofenceId: fence.id } });
    const code = String(i + 1).padStart(8, '0');
    await prisma.device.create({ data: { deviceId: `QAM-${code}`, code, secretHash: 'x', farmId: farm.id, animalId: animal.id, status: 'ONLINE' } });
  }
  const bucket = new Map<string, number>();
  countModelCalls(prisma, bucket);
  const rowsBefore = Object.fromEntries(Object.entries(prisma.tables).map(([k, v]) => [k, v.length]));
  let requests = 0;
  const next: number[] = Array.from({ length: collars }, (_, i) => i);   // one collar per second at the start: staggered
  for (let sec = 0; sec <= seconds; sec++) {
    jest.setSystemTime(T0 + sec * 1000);
    for (let i = 0; i < collars; i++) {
      if (next[i] > sec) continue;
      const dev = await prisma.device.findUnique({ where: { code: String(i + 1).padStart(8, '0') }, include: { farm: true, animal: { include: { activeGeofence: true } } } });
      devices[i] = dev;
      // a small jitter of the true position around `insideM` metres inside the border (a standing animal)
      const lat = 43.655 - (insideM + ((sec * 7 + i) % 5) * 0.5) / M_PER_DEG;
      const r: any = await svc.processDeviceTelemetry(dev, { deviceId: dev.deviceId, timestamp: new Date(T0 + sec * 1000).toISOString(), latitude: lat, longitude: 51.157, accuracy: 5, signal: -70, satellites: 9 } as any);
      requests++;
      next[i] = sec + Math.max(1, r.nearBorderIntervalSec ?? Math.min(r.nextInterval, 5));    // the collar's protective timer: its own 5 s unless stretched
    }
  }
  const rowsAfter = Object.fromEntries(Object.entries(prisma.tables).map(([k, v]) => [k, v.length]));
  jest.useRealTimers();
  const perReq: Record<string, number> = {};
  let total = 0;
  for (const [k, v] of bucket) { perReq[k] = +(v / requests).toFixed(2); total += v; }
  const day = 86_400 / seconds;
  const rows: Record<string, number> = {};
  for (const k of Object.keys(rowsAfter)) if (rowsAfter[k] - rowsBefore[k]) rows[k] = Math.round((rowsAfter[k] - rowsBefore[k]) * day);
  return { requests, queriesPerRequest: +(total / requests).toFixed(2), perReq, rowsPerDay: rows, requestsPerDay: Math.round(requests * day) };
}

describe('database load of a Wi-Fi collar at the fence (in-memory FakePrisma, operations counted, not timed)', () => {
  for (const [collars, insideM, label] of [[1, 12, 'YELLOW'], [30, 12, 'YELLOW'], [1, 3, 'ORANGE'], [1, -30, 'RED']] as Array<[number, number, string]>) {
    it(`${collars} collar(s) at the fence (${label}): queries per request and rows per day`, async () => {
      const r = await measure(collars, insideM, 1800);
      // eslint-disable-next-line no-console
      console.log(`[db] ${collars} collar(s) ${label}: ${r.requests} requests in 1800 s (${r.requestsPerDay}/day); queries per request ${r.queriesPerRequest} (includes the auth guard's device.findUnique, which this harness issues itself) ${JSON.stringify(r.perReq)}; rows written per day ${JSON.stringify(r.rowsPerDay)}`);
      expect(r.queriesPerRequest).toBeLessThan(30);
    }, 120_000);
  }
});
