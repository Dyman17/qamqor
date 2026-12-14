import * as fs from 'fs';
import * as path from 'path';
import { PrismaClient } from '@prisma/client';
import { AlertsService } from '../../src/alerts/alerts.service';
import { DevicesService } from '../../src/devices/devices.service';
import { acquireDbLock, describePg, newPrisma, releaseDbLock, resetDb, TEST_DB_URL } from './pg-harness';

/** Phase A on a real PostgreSQL: the base alert names its base in ONE round of queries, never another farm's base; migration 0021 backfills. */
describePg('phase A on PostgreSQL', () => {
  let prisma: PrismaClient;
  let counter: PrismaClient;
  const queries: string[] = [];
  beforeAll(async () => {
    await acquireDbLock();
    prisma = newPrisma();
    counter = new PrismaClient({ datasourceUrl: TEST_DB_URL, log: [{ emit: 'event', level: 'query' }] });
    (counter as any).$on('query', (e: any) => queries.push(e.query));
  });
  afterAll(async () => { await prisma.$disconnect(); await counter.$disconnect(); releaseDbLock(); });
  beforeEach(() => resetDb(prisma));

  async function farm(name: string) {
    const u = await prisma.user.create({ data: { email: `u${Math.random()}@test.local`, passwordHash: 'x', fullName: name } });
    return prisma.farm.create({ data: { name, ownerId: u.id } });
  }

  it('lists 32 alerts of ten bases with names and last-heard times in a constant number of queries; a base of another farm is never named', async () => {
    const A = await farm('A');
    const B = await farm('B');
    const heard = new Date('2026-12-01T09:00:00Z');
    const gws = [];
    for (let i = 0; i < 10; i++) gws.push(await prisma.gateway.create({ data: { farmId: A.id, name: `Base ${i}`, keyHash: `k${Math.random()}`, keyPrefix: 'q', lastHeartbeatAt: heard } }));
    const foreign = await prisma.gateway.create({ data: { farmId: B.id, name: 'Foreign base', keyHash: `k${Math.random()}`, keyPrefix: 'q', lastHeartbeatAt: heard } });
    const svcWrite = new AlertsService(prisma as any);
    for (const g of gws) {
      await svcWrite.triggerGatewayOffline({ farmId: A.id, gatewayId: g.id, gatewayName: g.name, lastHeartbeatAt: heard });
      await svcWrite.resolveGatewayOffline({ farmId: A.id, gatewayId: g.id, gatewayName: g.name });
      await svcWrite.triggerGatewayOffline({ farmId: A.id, gatewayId: g.id, gatewayName: g.name, lastHeartbeatAt: heard });
    }
    // a corrupted row: A's alert pointing at B's base must not leak its name
    await prisma.alert.create({ data: { farmId: A.id, type: 'GATEWAY_OFFLINE', severity: 'CRITICAL', message: 'x', gatewayId: foreign.id } });
    await prisma.alert.create({ data: { farmId: A.id, type: 'GEOFENCE_BREACH', severity: 'WARNING', message: 'y' } });

    queries.length = 0;
    const svc = new AlertsService(counter as any);
    const page = await svc.listAlerts('u', A.id, { limit: 100 });
    const selects = queries.filter((q) => /^SELECT/i.test(q));
    expect(page.items.length).toBe(32);
    expect(selects.length).toBeLessThanOrEqual(3);                       // alerts + animals + gateways, not one per row
    const named = page.items.filter((x) => x.gatewayName);
    expect(named.length).toBe(30);                                       // per base: OFFLINE (resolved), RESTORED, OFFLINE again
    expect(named.every((x) => x.gatewayName!.startsWith('Base ') && x.gatewayLastSeenAt === heard.toISOString())).toBe(true);
    expect(page.items.some((x) => x.gatewayName === 'Foreign base')).toBe(false);
    const breach = page.items.find((x) => x.type === 'GEOFENCE_BREACH')!;
    expect(breach.gatewayName).toBeNull();
    expect(breach.gatewayLastSeenAt).toBeNull();
  });

  it('a collar answer carries batteryMv from the stored value and null otherwise', async () => {
    const A = await farm('A');
    await prisma.device.create({ data: { deviceId: 'QAM-11111111', code: '11111111', secretHash: 'h1', farmId: A.id, status: 'ONLINE', lastBatteryMv: 3650 } });
    await prisma.device.create({ data: { deviceId: 'QAM-22222222', code: '22222222', secretHash: 'h2', farmId: A.id, status: 'ONLINE' } });
    const list: any[] = await new DevicesService(prisma as any).listDevices('u', A.id);
    expect(list.find((d) => d.deviceId === 'QAM-11111111').batteryMv).toBe(3650);
    expect(list.find((d) => d.deviceId === 'QAM-22222222').batteryMv).toBeNull();
  });

  it('migration 0021 on existing rows: links OFFLINE alerts of an existing base of the same farm, leaves everything else, is re-runnable after rollback', async () => {
    const dir = path.join(__dirname, '..', '..', 'prisma', 'migrations', '0021_alert_gateway');
    const up = fs.readFileSync(path.join(dir, 'migration.sql'), 'utf8');
    const down = fs.readFileSync(path.join(dir, 'down.sql'), 'utf8');
    const stmts = (sql: string) => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').split(';').map((s) => s.trim()).filter(Boolean);
    const A = await farm('A');
    const B = await farm('B');
    const g = await prisma.gateway.create({ data: { farmId: A.id, name: 'Base', keyHash: `k${Math.random()}`, keyPrefix: 'q' } });
    const gB = await prisma.gateway.create({ data: { farmId: B.id, name: 'BBase', keyHash: `k${Math.random()}`, keyPrefix: 'q' } });
    for (const s of stmts(down)) await prisma.$executeRawUnsafe(s);                    // the world before 0021
    await prisma.$executeRawUnsafe(`INSERT INTO alerts (id, "farmId", type, severity, status, message, "dedupeKey", "createdAt") VALUES
      ('00000000-0000-0000-0000-000000000001', '${A.id}', 'GATEWAY_OFFLINE', 'CRITICAL', 'ACTIVE', 'x', 'GATEWAY_OFFLINE:${g.id}', now()),
      ('00000000-0000-0000-0000-000000000002', '${A.id}', 'GATEWAY_OFFLINE', 'CRITICAL', 'RESOLVED', 'x', 'GATEWAY_OFFLINE:${gB.id}', now()),
      ('00000000-0000-0000-0000-000000000003', '${A.id}', 'GATEWAY_OFFLINE', 'CRITICAL', 'RESOLVED', 'x', 'GATEWAY_OFFLINE:gone', now()),
      ('00000000-0000-0000-0000-000000000004', '${A.id}', 'GATEWAY_RESTORED', 'INFO', 'RESOLVED', 'x', NULL, now())`);
    for (const s of stmts(up)) await prisma.$executeRawUnsafe(s);
    const rows: any[] = await prisma.$queryRawUnsafe('SELECT id, "gatewayId" FROM alerts ORDER BY id');
    expect(rows.map((r) => r.gatewayId)).toEqual([g.id, null, null, null]);          // own base linked; another farm's, a vanished one and a note are not
    expect(rows.length).toBe(4);                                                      // nothing lost
  });
});
