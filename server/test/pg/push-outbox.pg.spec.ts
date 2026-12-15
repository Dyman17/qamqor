import * as fs from 'fs';
import * as path from 'path';
import { PrismaClient } from '@prisma/client';
import { AlertsService } from '../../src/alerts/alerts.service';
import { PushDispatcher } from '../../src/push/push-dispatcher.service';
import { PushService } from '../../src/push/push.service';
import { PushMessage, PushResult, PushSender } from '../../src/push/push-sender';
import { World, acquireDbLock, describePg, releaseDbLock, newPrisma, resetDb, seedWorld } from './pg-harness';

/**
 * 10a / 10b on a real PostgreSQL (NOT run in the authoring session: no database was available; CI runs it). Needs migration 0025.
 * The transaction (alert + outbox rows), the unique keys, the cascades and two dispatchers racing.
 */
class FakeSender extends PushSender {
  available = true;
  sent: PushMessage[] = [];
  async send(m: PushMessage): Promise<PushResult> { await new Promise((r) => setTimeout(r, 2)); this.sent.push(m); return { ok: true }; }
}
const tok = (i: number) => `fcm-token-${String(i).padStart(3, '0')}-aaaaaaaaaaaaaaaaaaaaaaaaaaaa`;

describePg('push subscriptions and outbox (migration 0025) on PostgreSQL', () => {
  let prisma: PrismaClient;
  let w: World;
  let gate: { enabled: boolean; wake: jest.Mock };
  let alerts: AlertsService;
  let n = 0;
  beforeAll(async () => { await acquireDbLock(); prisma = newPrisma(); });
  afterAll(async () => { await prisma.$disconnect(); releaseDbLock(); });
  beforeEach(async () => {
    await resetDb(prisma);
    await prisma.$executeRawUnsafe('TRUNCATE push_outbox, push_installations RESTART IDENTITY CASCADE');
    w = await seedWorld(prisma);
    n = 0;
    gate = { enabled: true, wake: jest.fn() };
    alerts = new AlertsService(prisma as any, gate as any);
  });

  const member = async (email: string) => {
    const u = await prisma.user.create({ data: { email: `${email}${Math.random()}@t.local`, passwordHash: 'x', fullName: email } });
    await prisma.farmMember.create({ data: { userId: u.id, farmId: w.farm.id, role: 'WORKER' } });
    return u;
  };
  const subscribe = async (userId: string) => {
    n++;
    return prisma.pushInstallation.create({ data: { id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, userId, farmId: w.farm.id, token: tok(n), locale: 'ru', consent: true, expiresAt: new Date(Date.now() + 1e9) } });
  };
  const breach = () => alerts.triggerGeofenceBreach({ farmId: w.farm.id, animalId: w.animal.id, animalName: 'A', deviceId: `QAM-${w.code}`, latitude: 43.6552, longitude: 51.157, freshBreach: true });

  it('the alert and its outbox rows commit together; a failure of the second rolls back the first', async () => {
    const u = await member('a');
    await subscribe(u.id);
    const a: any = await breach();
    expect(a).toMatchObject({ status: 'ACTIVE' });
    expect(await prisma.pushOutbox.count({ where: { alertId: a.id } })).toBe(1);
    expect(gate.wake).toHaveBeenCalledTimes(1);

    await prisma.alert.deleteMany({}); // cascades the row
    expect(await prisma.pushOutbox.count()).toBe(0);
    const mod = require('../../src/push/push-outbox');
    const spy = jest.spyOn(mod, 'enqueueBreachPush').mockRejectedValueOnce(new Error('outbox down'));
    await expect(breach()).rejects.toThrow('outbox down');
    spy.mockRestore();
    expect(await prisma.alert.count({ where: { type: 'GEOFENCE_BREACH' } })).toBe(0); // no alert without its pushes
    expect(gate.wake).toHaveBeenCalledTimes(1);
  });

  it('two writers of the same breach: one alert, one row per installation', async () => {
    const u = await member('a'); await subscribe(u.id);
    const [x, y] = await Promise.all([breach(), breach()]);
    expect((x as any).id).toBe((y as any).id);
    expect(await prisma.alert.count({ where: { type: 'GEOFENCE_BREACH' } })).toBe(1);
    expect(await prisma.pushOutbox.count()).toBe(1);
  });

  it('unique keys: (alertId, installationId) and the device token', async () => {
    const u = await member('a'); const inst = await subscribe(u.id);
    const a: any = await breach();
    await expect(prisma.pushOutbox.create({ data: { alertId: a.id, installationId: inst.id, expiresAt: new Date() } })).rejects.toMatchObject({ code: 'P2002' });
    await expect(prisma.pushInstallation.create({ data: { id: '99999999-9999-4999-8999-999999999999', userId: u.id, farmId: w.farm.id, token: inst.token, locale: 'ru', consent: true, expiresAt: new Date() } })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('PUT of one token under two installation ids at once leaves exactly one row', async () => {
    const u = await member('a');
    const svc = new PushService(prisma as any, new FakeSender());
    const T = tok(500);
    await Promise.all([
      svc.put(u.id, w.farm.id, '10000000-0000-4000-8000-000000000001', { token: T, locale: 'ru', consent: true }),
      svc.put(u.id, w.farm.id, '10000000-0000-4000-8000-000000000002', { token: T, locale: 'ru', consent: true }),
    ]);
    expect(await prisma.pushInstallation.count({ where: { token: T } })).toBe(1);
  });

  it('the same installation with another account and farm is replaced, not duplicated', async () => {
    const a = await member('a'); const b = await member('b');
    const other = await prisma.farm.create({ data: { name: 'Other', ownerId: b.id } });
    await prisma.farmMember.create({ data: { userId: b.id, farmId: other.id, role: 'OWNER' } });
    const svc = new PushService(prisma as any, new FakeSender());
    const id = '20000000-0000-4000-8000-000000000001';
    await svc.put(a.id, w.farm.id, id, { token: tok(600), locale: 'ru', consent: true });
    await svc.put(b.id, other.id, id, { token: tok(601), locale: 'kk', consent: true });
    const rows = await prisma.pushInstallation.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id, userId: b.id, farmId: other.id, locale: 'kk', token: tok(601) });
  });

  it('cascades: deleting an installation, an alert, a user or the farm removes the dependent rows', async () => {
    const u = await member('a'); const inst = await subscribe(u.id);
    await breach();
    await prisma.pushInstallation.delete({ where: { id: inst.id } });
    expect(await prisma.pushOutbox.count()).toBe(0);
    const u2 = await member('b'); await subscribe(u2.id);
    await prisma.user.delete({ where: { id: u2.id } });
    expect(await prisma.pushInstallation.count()).toBe(0);
    // a farm of its own (the seeded one has animals, devices and more that this test is not about)
    const u3 = await member('c');
    const lone = await prisma.farm.create({ data: { name: 'Lone', ownerId: u3.id } });
    await prisma.farmMember.create({ data: { userId: u3.id, farmId: lone.id, role: 'OWNER' } });
    await prisma.pushInstallation.create({ data: { id: '30000000-0000-4000-8000-000000000001', userId: u3.id, farmId: lone.id, token: tok(900), locale: 'ru', consent: true, expiresAt: new Date(Date.now() + 1e9) } });
    await prisma.farm.delete({ where: { id: lone.id } });
    expect(await prisma.pushInstallation.count({ where: { userId: u3.id } })).toBe(0);
  });

  it('two dispatchers racing for 20 rows send each exactly once', async () => {
    for (let i = 0; i < 20; i++) { const u = await member(`m${i}`); await subscribe(u.id); }
    await breach();
    expect(await prisma.pushOutbox.count({ where: { status: 'PENDING' } })).toBe(20);
    const sender = new FakeSender();
    const d1 = new PushDispatcher(prisma as any, sender, { SCHEDULER_ENABLED: 'false' });
    const d2 = new PushDispatcher(prisma as any, sender, { SCHEDULER_ENABLED: 'false' });
    const [a, b] = await Promise.all([d1.drain(), d2.drain()]);
    expect(a + b).toBe(20);
    expect(sender.sent).toHaveLength(20);
    expect(new Set(sender.sent.map((m) => m.token)).size).toBe(20);
    expect(await prisma.pushOutbox.count({ where: { status: 'SENT' } })).toBe(20);
  });

  it('a removed member gets nothing even though the row was queued', async () => {
    const u = await member('a'); await subscribe(u.id);
    await breach();
    await prisma.farmMember.deleteMany({ where: { userId: u.id } });
    const sender = new FakeSender();
    await new PushDispatcher(prisma as any, sender, { SCHEDULER_ENABLED: 'false' }).drain();
    expect(sender.sent).toHaveLength(0);
    expect(await prisma.pushInstallation.count()).toBe(0);
  });

  it('migration 0025 is additive and has a down script', () => {
    const dir = path.join(__dirname, '..', '..', 'prisma', 'migrations', '0025_push');
    const up = fs.readFileSync(path.join(dir, 'migration.sql'), 'utf8');
    expect(up).not.toMatch(/DROP|ALTER TABLE "(?!push_)/i);
    expect(fs.existsSync(path.join(dir, 'down.sql'))).toBe(true);
  });
});
