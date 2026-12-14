import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PrismaClient } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { assertTestDatabaseUrl } from '../setup/assert-test-db';
import { AlertsService } from '../../src/alerts/alerts.service';
import { CollarConfigService } from '../../src/collar-config/collar-config.service';
import { GeofenceService } from '../../src/geofences/geofence.service';
import { SignalsService } from '../../src/signals/signals.service';
import { LiveViewersService } from '../../src/telemetry/live-viewers.service';
import { TelemetryService } from '../../src/telemetry/telemetry.service';

/**
 * Opt-in integration tests against a REAL, disposable PostgreSQL (the schema must be migrated: `prisma migrate deploy`).
 * They run only when DATABASE_URL_TEST is set AND passes assertTestDatabaseUrl (local host, database name ending in `_test`);
 * otherwise every `describePg` is skipped, so a plain `jest` run never touches a database.
 *
 *   DATABASE_URL=<same> DIRECT_URL=<same> npx prisma migrate deploy
 *   DATABASE_URL_TEST=postgresql://postgres:test@127.0.0.1:15439/fix_test npx jest test/pg
 */
// Real database round trips: a busy machine must not turn into a timeout whose leftover queries disturb the next test.
jest.setTimeout(60_000);

export const TEST_DB_URL = process.env.DATABASE_URL_TEST;
let enabled = false;
try {
  assertTestDatabaseUrl(TEST_DB_URL);
  enabled = true;
} catch {
  enabled = false;
}
export const PG_ENABLED = enabled;
export const describePg: typeof describe = (enabled ? describe : describe.skip) as typeof describe;

export const SQUARE = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.165, 43.645], [51.165, 43.655], [51.15, 43.655], [51.15, 43.645]]] };
export const INSIDE = { latitude: 43.65, longitude: 51.157 };
export const OUTSIDE = { latitude: 43.6552, longitude: 51.157 }; // RED

export function newPrisma(): PrismaClient {
  assertTestDatabaseUrl(TEST_DB_URL); // belt and braces: never connect anywhere else
  return new PrismaClient({ datasourceUrl: TEST_DB_URL });
}

export async function resetDb(prisma: PrismaClient): Promise<void> {
  assertTestDatabaseUrl(TEST_DB_URL);
  await prisma.$executeRawUnsafe(
    'TRUNCATE telemetry, alerts, signal_events, device_commands, devices, animals, gateways, geofences, farm_members, farms, users RESTART IDENTITY CASCADE',
  );
}

export interface World {
  prisma: PrismaClient;
  env: Record<string, string>;
  alerts: AlertsService;
  signals: SignalsService;
  svc: TelemetryService;
  farm: any;
  animal: any;
  gateway: any;
  principal: { id: string; farmId: string; name: string; minIntervalSec: number };
  code: string;
  /** The device exactly as DeviceAuthGuard loads it for a request. */
  loadDevice: (code?: string) => Promise<any>;
  /** One gateway packet (a fresh DTO per call). */
  send: (dto: Record<string, any>, opts?: { code?: string }) => Promise<any>;
}

export async function seedWorld(prisma: PrismaClient, over: { lastSeenAt?: Date | null; isOutside?: boolean } = {}): Promise<World> {
  const user = await prisma.user.create({ data: { email: `u${Math.random()}@test.local`, passwordHash: 'x', fullName: 'T' } });
  const farm = await prisma.farm.create({ data: { name: 'F', ownerId: user.id } });
  const fence = await prisma.geofence.create({ data: { farmId: farm.id, name: 'pen', polygonJson: SQUARE } });
  const animal = await prisma.animal.create({
    data: {
      farmId: farm.id, name: 'Mira', tagNumber: 'A-1', species: 'CATTLE', activeGeofenceId: fence.id,
      lastSeenAt: over.lastSeenAt === undefined ? new Date(Date.now() - 3600_000) : over.lastSeenAt,
      lastLatitude: INSIDE.latitude, lastLongitude: INSIDE.longitude, isOutsideGeofence: over.isOutside ?? false,
    },
  });
  const code = '11111111';
  await prisma.device.create({
    data: { deviceId: `QAM-${code}`, code, secretHash: `h${Math.random()}`, farmId: farm.id, animalId: animal.id, status: 'ONLINE', lastHeartbeatAt: new Date(Date.now() - 60_000) },
  });
  const gateway = await prisma.gateway.create({ data: { farmId: farm.id, name: 'base', keyHash: `k${Math.random()}`, keyPrefix: 'qgw_test' } });
  const env: Record<string, string> = { TELEMETRY_STORE_MIN_SEC: '0' };
  const config = { get: (k: string, d?: any) => env[k] ?? d } as unknown as ConfigService;
  const alerts = new AlertsService(prisma as any);
  const signals = new SignalsService(prisma as any, alerts);
  const svc = new TelemetryService(prisma as any, new GeofenceService(prisma as any), alerts, config, signals, new LiveViewersService(), new CollarConfigService(prisma as any, config));
  const principal = { id: gateway.id, farmId: farm.id, name: gateway.name, minIntervalSec: 60 };
  const loadDevice = (c = code) =>
    prisma.device.findUnique({ where: { code: c }, include: { farm: true, animal: { include: { activeGeofence: true } } } });
  const send = async (dto: Record<string, any>, opts: { code?: string } = {}) => {
    const device = await loadDevice(opts.code);
    return svc.processDeviceTelemetry(device, { code: opts.code ?? code, transport: 'LORA', accuracy: 5, rssi: -95, ...INSIDE, ...dto, deviceId: (device as any).deviceId } as any, { gateway: principal });
  };
  return { prisma, env, alerts, signals, svc, farm, animal, gateway, principal, code, loadDevice, send };
}

/** The outcome of a call as a status: 200 or the HTTP status of the exception. */
export async function statusOf(p: Promise<any>): Promise<{ status: number; body: any; error?: any }> {
  try {
    return { status: 200, body: await p };
  } catch (e: any) {
    const status = typeof e?.getStatus === 'function' ? e.getStatus() : 500;
    return { status, body: e?.getResponse?.() ?? null, error: e };
  }
}

export const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();

/**
 * The spec files of this folder share ONE database and truncate it between tests, but jest runs files in parallel workers: this
 * cross-process mutex (an exclusively created file) makes them take turns. A lock older than 10 minutes is a crashed run's.
 */
const LOCK = path.join(os.tmpdir(), 'qamqor-pg-specs.lock');
export async function acquireDbLock(): Promise<void> {
  for (let i = 0; i < 6000; i++) {
    try {
      fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx' });
      return;
    } catch {
      try {
        if (Date.now() - fs.statSync(LOCK).mtimeMs > 600_000) fs.unlinkSync(LOCK);
      } catch { /* released meanwhile */ }
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  throw new Error('could not get the pg spec lock');
}
export function releaseDbLock(): void {
  try {
    fs.unlinkSync(LOCK);
  } catch { /* already gone */ }
}
