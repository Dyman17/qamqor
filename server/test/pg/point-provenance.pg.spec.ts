import { PrismaClient } from '@prisma/client';
import { World, acquireDbLock, describePg, releaseDbLock, iso, newPrisma, resetDb, seedWorld } from './pg-harness';
import { AnimalsService } from '../../src/animals/animals.service';

/**
 * 8b on a real PostgreSQL (NOT run in the authoring session: no database was available). Needs migration 0023 applied.
 * Origin of the stored points: both write paths, in-order queue after a live point, concurrent packets, the lookup index, the track answer.
 */
const MIN = 60_000;

describePg('point provenance (migration 0023) on PostgreSQL', () => {
  let prisma: PrismaClient;
  let w: World;
  let boot = 500;
  const rows = () => prisma.telemetry.findMany({ where: { deviceId: `QAM-${w.code}` }, orderBy: { timestamp: 'asc' } });
  beforeAll(async () => { await acquireDbLock(); prisma = newPrisma(); });
  afterAll(async () => { await prisma.$disconnect(); releaseDbLock(); });
  beforeEach(async () => { await resetDb(prisma); w = await seedWorld(prisma); boot++; });

  it('a gateway packet (claim path) stores the origin fields; a row that predates them reads null', async () => {
    await w.send({ seq: 1, bootId: boot, timestamp: iso(-5_000) });
    const [r] = await rows();
    expect(r).toMatchObject({ pointSource: 'GPS', timeReliable: true, backfill: false });
    expect(r.segmentId).toEqual(expect.any(String));
    await prisma.$executeRawUnsafe(`UPDATE telemetry SET "pointSource" = NULL, "timeReliable" = NULL, "segmentId" = NULL, backfill = NULL`);
    const track = await new AnimalsService(prisma as any).getAnimalTrack('u', w.farm.id, w.animal.id, { limit: 10 });
    expect(track.points[0]).toMatchObject({ source: null, timeReliable: null, backfill: null, segmentId: null });
  });

  it('a queue of 5 points 1 minute apart uploaded in order after a live point is one segment, the live point another', async () => {
    await w.send({ seq: 1, bootId: boot, timestamp: iso(-30_000) });
    for (let i = 0; i < 5; i++) await w.send({ seq: 2 + i, bootId: boot, backfill: true, timestamp: iso(-(9 - i) * MIN) });
    const q = (await rows()).filter((r) => r.backfill === true);
    expect(q).toHaveLength(5);
    expect(new Set(q.map((r) => r.segmentId)).size).toBe(1);
  });

  it('an unreliable clock and a gap over 10 minutes split segments', async () => {
    await w.send({ seq: 1, bootId: boot, backfill: true, timestamp: iso(-30 * MIN) });
    await w.send({ seq: 2, bootId: boot, backfill: true, timestamp: iso(-10 * MIN) });
    await w.send({ seq: 3, bootId: boot, timestamp: undefined, ageSec: 60, timeValid: false });
    const r = await rows();
    expect(new Set(r.map((x) => x.segmentId)).size).toBe(3);
    expect(r.find((x) => x.timeReliable === false)).toBeDefined();
  });

  it('two packets of one device processed at the same moment never share a wrong segment: ids are equal or distinct, never missing', async () => {
    await Promise.all([1, 2, 3, 4].map((i) => w.send({ seq: i, bootId: boot, timestamp: iso(-i * 1000) })));
    const r = await rows();
    expect(r).toHaveLength(4);
    for (const x of r) expect(x.segmentId).toEqual(expect.any(String));
  });

  it('the previous-point lookup is served by the (deviceId, timestamp DESC) index', async () => {
    await w.send({ seq: 1, bootId: boot, timestamp: iso(-5_000) });
    await prisma.$executeRawUnsafe('SET enable_seqscan = off');
    const plan: any[] = await prisma.$queryRawUnsafe(
      `EXPLAIN SELECT "timestamp" FROM telemetry WHERE "deviceId" = 'QAM-${w.code}' AND latitude IS NOT NULL AND "timestamp" <= now() ORDER BY "timestamp" DESC LIMIT 1`,
    );
    expect(plan.map((p) => p['QUERY PLAN']).join('\n')).toMatch(/telemetry_deviceId_timestamp_idx/);
  });
});
