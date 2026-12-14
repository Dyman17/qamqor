import { PrismaClient } from '@prisma/client';
import { World, acquireDbLock, describePg, releaseDbLock, iso, newPrisma, resetDb, seedWorld } from './pg-harness';

/**
 * 9a on a real PostgreSQL (NOT run in the authoring session: no database was available). Needs migration 0024 applied.
 * The pair (voltage, time of the sample, link) is ONE conditional UPDATE: whatever the order or concurrency of packets, the stored pair is
 * the one with the newest sample time, and the three columns always belong to the same packet.
 */
const MIN = 60_000;

describePg('collar voltage pair (migration 0024) on PostgreSQL', () => {
  let prisma: PrismaClient;
  let w: World;
  let boot = 900;
  const dev = () => prisma.device.findUniqueOrThrow({ where: { code: w.code } });
  beforeAll(async () => { await acquireDbLock(); prisma = newPrisma(); });
  afterAll(async () => { await prisma.$disconnect(); releaseDbLock(); });
  beforeEach(async () => { await resetDb(prisma); w = await seedWorld(prisma); w.env.COLLAR_BATTERY_ENABLED = 'true'; boot++; });

  it('concurrent packets in any order leave the newest sample, and its own voltage and link', async () => {
    const samples = [0, 1, 2, 3, 4, 5].map((i) => ({ seq: i + 1, mv: 3600 + i * 10, at: iso(-(60 - i * 10) * 1000) }));
    await Promise.all([...samples].reverse().map((s) => w.send({ seq: s.seq, bootId: boot, timestamp: s.at, batteryMv: s.mv })));
    const d = await dev();
    const newest = samples[samples.length - 1];
    expect(d.lastBatteryMv).toBe(newest.mv);
    expect(d.batteryMeasuredAt!.toISOString()).toBe(newest.at);
    expect(d.batterySource).toBe('LORA');
  });

  it('an older packet after a newer one changes nothing; a packet without a value erases nothing; the old column is untouched on null', async () => {
    await w.send({ seq: 1, bootId: boot, timestamp: iso(-1000), batteryMv: 3900 });
    const before = await dev();
    await w.send({ seq: 2, bootId: boot, timestamp: iso(-5 * MIN), batteryMv: 3000 });
    await w.send({ seq: 3, bootId: boot, timestamp: iso(-500) });
    const after = await dev();
    expect({ mv: after.lastBatteryMv, at: after.batteryMeasuredAt, src: after.batterySource }).toEqual({ mv: before.lastBatteryMv, at: before.batteryMeasuredAt, src: before.batterySource });
  });

  it('a voltage stored before the migration (no time) is replaced by the first sample that has one, and never shown as a measurement before', async () => {
    await prisma.device.update({ where: { code: w.code }, data: { lastBatteryMv: 3300, batteryMeasuredAt: null, batterySource: null } });
    await w.send({ seq: 1, bootId: boot, timestamp: iso(-1000), batteryMv: 3800 });
    const d = await dev();
    expect(d).toMatchObject({ lastBatteryMv: 3800, batterySource: 'LORA' });
    expect(d.batteryMeasuredAt).not.toBeNull();
  });
});
