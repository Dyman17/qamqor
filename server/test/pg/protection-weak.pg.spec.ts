import { PrismaClient } from '@prisma/client';
import { World, acquireDbLock, describePg, releaseDbLock, iso, newPrisma, resetDb, seedWorld } from './pg-harness';

/**
 * protectionWeak / signalled on a REAL PostgreSQL (NOT run in the authoring session: no database or Docker was available). Needs migration 0027.
 * The state is written by an OPTIMISTIC conditional UPDATE (the exact stored protectionStateAt the decision was derived from), so packets that
 * run truly in parallel can never leave a `since` or a value computed from an old read, and the open alert stays one per collar.
 */
const MIN = 60_000;

describePg('protection state (migration 0027) on PostgreSQL', () => {
  let prisma: PrismaClient;
  let w: World;
  let boot = 1700;
  let seq = 0;
  const dev = () => prisma.device.findUniqueOrThrow({ where: { code: w.code } });
  const pkt = (over: Record<string, any>) => w.send({ seq: ++seq, bootId: boot, ...over });
  beforeAll(async () => { await acquireDbLock(); prisma = newPrisma(); });
  afterAll(async () => { await prisma.$disconnect(); releaseDbLock(); });
  beforeEach(async () => { await resetDb(prisma); w = await seedWorld(prisma); boot++; seq = 0; });

  it('the columns exist and the flags land in the history row', async () => {
    await pkt({ timestamp: iso(-1000), protectionWeak: true, signalled: true });
    const row = await prisma.telemetry.findFirstOrThrow({ where: { deviceId: `QAM-${w.code}` } });
    expect(row).toMatchObject({ protectionWeak: true, signalled: true });
    const d = await dev();
    expect(d.protectionWeakSince).not.toBeNull();
    expect(d.protectionStateAt).not.toBeNull();
  });

  it('parallel weak packets inside the refresh interval: the stored time is one of the samples and at most the refresh interval behind the newest', async () => {
    // The six samples span 50 s. An UNCHANGED state is not re-written while the stored time is younger than the refresh interval (5 min),
    // so the stored time legitimately stays at whichever sample was applied first, but never more than that interval behind the newest.
    const samples = [0, 1, 2, 3, 4, 5].map((i) => iso(-(60 - i * 10) * 1000));
    await Promise.all([...samples].reverse().map((t) => pkt({ timestamp: t, protectionWeak: true })));
    const d = await dev();
    expect(samples).toContain(d.protectionStateAt!.toISOString());
    expect(Date.parse(samples[5]) - d.protectionStateAt!.getTime()).toBeLessThan(5 * MIN);
    expect(samples).toContain(d.protectionWeakSince!.toISOString());
    expect(d.protectionWeakSince!.getTime()).toBeLessThanOrEqual(d.protectionStateAt!.getTime());
    expect(await prisma.telemetry.count({ where: { deviceId: `QAM-${w.code}` } })).toBe(6); // every packet is history
  });

  it('two weak samples farther apart than the refresh interval (inside the accepted live age): the newest always wins (10 rounds)', async () => {
    for (let i = 0; i < 10; i++) {
      await resetDb(prisma); w = await seedWorld(prisma); boot++; seq = 0;
      const t1 = iso(-590_000), t2 = iso(-10_000); // 580 s apart > 300 s, both within the 600 s live window
      await Promise.all([pkt({ timestamp: t1, protectionWeak: true }), pkt({ timestamp: t2, protectionWeak: true })]);
      const d = await dev();
      expect(d.protectionStateAt!.toISOString()).toBe(t2);
      expect([t1, t2]).toContain(d.protectionWeakSince!.toISOString());
    }
  });

  it('weak at t1 and clear at t2 in parallel (20 rounds): the later sample always wins', async () => {
    for (let i = 0; i < 20; i++) {
      await resetDb(prisma); w = await seedWorld(prisma); boot++; seq = 0;
      const t1 = iso(-30_000), t2 = iso(-10_000);
      await Promise.all([pkt({ timestamp: t1, protectionWeak: true }), pkt({ timestamp: t2, protectionWeak: false })]);
      const d = await dev();
      expect({ since: d.protectionWeakSince, at: d.protectionStateAt?.toISOString() }).toEqual({ since: null, at: t2 });
    }
  });

  it('clear at t1 and weak at t2 in parallel (20 rounds): weak since t2, whatever the order', async () => {
    for (let i = 0; i < 20; i++) {
      await resetDb(prisma); w = await seedWorld(prisma); boot++; seq = 0;
      const t1 = iso(-30_000), t2 = iso(-10_000);
      await Promise.all([pkt({ timestamp: t2, protectionWeak: true }), pkt({ timestamp: t1, protectionWeak: false })]);
      const d = await dev();
      expect({ since: d.protectionWeakSince?.toISOString(), at: d.protectionStateAt?.toISOString() }).toEqual({ since: t2, at: t2 });
    }
  });

  it('parallel weak packets past the 30 minute hold raise exactly one open PROTECTION_WEAK', async () => {
    await prisma.device.update({ where: { code: w.code }, data: { protectionWeakSince: new Date(Date.now() - 40 * MIN), protectionStateAt: new Date(Date.now() - 5 * MIN) } });
    await Promise.all([0, 1, 2, 3, 4, 5].map((i) => pkt({ timestamp: iso(-(30 - i * 4) * 1000), protectionWeak: true })));
    const alerts = await prisma.alert.findMany({ where: { type: 'PROTECTION_WEAK' } });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ status: 'ACTIVE', severity: 'WARNING', farmId: w.farm.id });
    expect(await prisma.pushOutbox.count()).toBe(0);
  });

  it('a retransmitted (bootId, seq) in parallel with itself changes the state once', async () => {
    const t = iso(-1000);
    const s = ++seq;
    await Promise.all([0, 1, 2].map(() => w.send({ seq: s, bootId: boot, timestamp: t, protectionWeak: true }).catch(() => null)));
    expect(await prisma.telemetry.count({ where: { deviceId: `QAM-${w.code}` } })).toBe(1);
    expect((await dev()).protectionStateAt!.toISOString()).toBe(t);
  });
});
