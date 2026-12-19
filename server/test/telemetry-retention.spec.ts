import { TelemetryRetentionService, RETENTION_BATCH_SIZE, TELEMETRY_RETENTION_LOCK_KEY } from '../src/telemetry/telemetry-retention.service';
import { validateEnv } from '../src/config/env.validation';
import { loadAppConfig } from '../src/config/config';

const base = { DATABASE_URL: 'x', JWT_SECRET: 'Zq81xLmPw0RtYh43VbNc72KdFg56JsAe9' };

function world(deletes: number[], locked = true) {
  const queue = [...deletes];
  const tx: any = {
    $queryRaw: jest.fn(async () => [{ locked }]),
    $executeRaw: jest.fn(async () => queue.shift() ?? 0),
  };
  const prisma: any = { $transaction: jest.fn(async (fn: any) => fn(tx)) };
  return { tx, prisma, svc: new TelemetryRetentionService(prisma) };
}

describe('TelemetryRetentionService', () => {
  const OLD = process.env.TELEMETRY_RETENTION_DAYS;
  afterEach(() => {
    if (OLD === undefined) delete process.env.TELEMETRY_RETENTION_DAYS;
    else process.env.TELEMETRY_RETENTION_DAYS = OLD;
  });

  it('disabled by default (0): no transaction at all', async () => {
    delete process.env.TELEMETRY_RETENTION_DAYS;
    const w = world([5]);
    await expect(w.svc.run()).resolves.toEqual({ locked: false, deleted: 0 });
    expect(w.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('deletes in batches until a short batch, with the cutoff of N days', async () => {
    process.env.TELEMETRY_RETENTION_DAYS = '180';
    const w = world([RETENTION_BATCH_SIZE, RETENTION_BATCH_SIZE, 40]);
    const now = new Date('2026-12-20T00:00:00Z');
    await expect(w.svc.run(now, { pauseMs: 0 })).resolves.toEqual({ locked: true, deleted: 2040 });
    expect(w.tx.$executeRaw).toHaveBeenCalledTimes(3);
    const cutoff = w.tx.$executeRaw.mock.calls[0][1] as Date;
    expect(cutoff.getTime()).toBe(now.getTime() - 180 * 86_400_000);
    expect(w.tx.$queryRaw.mock.calls[0].slice(1)).toEqual([TELEMETRY_RETENTION_LOCK_KEY]);
  });

  it('stops at the per-run cap and never asks for more than the cap allows', async () => {
    process.env.TELEMETRY_RETENTION_DAYS = '30';
    const w = world([1000, 1000, 500, 1000]);
    const r = await w.svc.run(new Date(), { pauseMs: 0, maxPerRun: 2500 });
    expect(r.deleted).toBe(2500);
    expect(w.tx.$executeRaw).toHaveBeenCalledTimes(3);
    expect(w.tx.$executeRaw.mock.calls[2][2]).toBe(500);
  });

  it('does nothing when another instance holds the lock', async () => {
    process.env.TELEMETRY_RETENTION_DAYS = '30';
    const w = world([1000], false);
    await expect(w.svc.run(new Date(), { pauseMs: 0 })).resolves.toEqual({ locked: false, deleted: 0 });
    expect(w.tx.$executeRaw).not.toHaveBeenCalled();
  });
});

describe('TELEMETRY_RETENTION_DAYS validation', () => {
  it.each(['0', '30', '180', '3650', '', undefined])('accepts %p', (v) => {
    expect(() => validateEnv({ ...base, TELEMETRY_RETENTION_DAYS: v })).not.toThrow();
  });
  it.each(['1', '29', '3651', '-5', '1.5', 'abc'])('rejects %p', (v) => {
    expect(() => validateEnv({ ...base, TELEMETRY_RETENTION_DAYS: v })).toThrow(/TELEMETRY_RETENTION_DAYS/);
  });
  it('defaults to 0', () => {
    expect(loadAppConfig({}).telemetryRetentionDays).toBe(0);
  });
});
