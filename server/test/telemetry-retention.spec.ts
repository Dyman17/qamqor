import { Logger } from '@nestjs/common';
import { TelemetryRetentionService, RETENTION_BATCH_SIZE, RETENTION_MAX_PER_RUN, TELEMETRY_RETENTION_LOCK_KEY, nextRunDelayMs } from '../src/telemetry/telemetry-retention.service';
import { validateEnv } from '../src/config/env.validation';
import { loadAppConfig } from '../src/config/config';

const base = { DATABASE_URL: 'x', JWT_SECRET: 'Zq81xLmPw0RtYh43VbNc72KdFg56JsAe9' };

function world(deletes: Array<number | Error>, lockResults: boolean[] = []) {
  const queue = [...deletes];
  const locks = [...lockResults];
  const txs: any[] = [];
  const prisma: any = {
    $transaction: jest.fn(async (fn: any) => {
      const tx: any = {
        $queryRaw: jest.fn(async () => [{ locked: locks.length ? locks.shift() : true }]),
        $executeRaw: jest.fn(async () => {
          const v = queue.shift() ?? 0;
          if (v instanceof Error) throw v;
          return v;
        }),
      };
      txs.push(tx);
      return fn(tx);
    }),
  };
  return { txs, prisma, svc: new TelemetryRetentionService(prisma) };
}

describe('TelemetryRetentionService', () => {
  const OLD = process.env.TELEMETRY_RETENTION_DAYS;
  afterEach(() => {
    jest.restoreAllMocks();
    if (OLD === undefined) delete process.env.TELEMETRY_RETENTION_DAYS;
    else process.env.TELEMETRY_RETENTION_DAYS = OLD;
  });

  it('disabled by default (0): no transaction at all', async () => {
    delete process.env.TELEMETRY_RETENTION_DAYS;
    const w = world([5]);
    await expect(w.svc.run()).resolves.toEqual({ locked: false, deleted: 0 });
    expect(w.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('one short transaction per batch, until a short batch, with the cutoff of N days', async () => {
    process.env.TELEMETRY_RETENTION_DAYS = '180';
    const w = world([RETENTION_BATCH_SIZE, RETENTION_BATCH_SIZE, 40]);
    const now = new Date('2026-12-20T00:00:00Z');
    await expect(w.svc.run(now, { pauseMs: 0 })).resolves.toEqual({ locked: true, deleted: 2040 });
    expect(w.prisma.$transaction).toHaveBeenCalledTimes(3);
    for (const tx of w.txs) {
      expect(tx.$queryRaw.mock.calls[0].slice(1)).toEqual([TELEMETRY_RETENTION_LOCK_KEY]);
      expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    }
    expect((w.txs[0].$executeRaw.mock.calls[0][1] as Date).getTime()).toBe(now.getTime() - 180 * 86_400_000);
  });

  it('stops at the per-run cap (default 50k) and never asks for more than the cap allows', async () => {
    expect(RETENTION_MAX_PER_RUN).toBe(50_000);
    process.env.TELEMETRY_RETENTION_DAYS = '30';
    const w = world([1000, 1000, 500, 1000]);
    const r = await w.svc.run(new Date(), { pauseMs: 0, maxPerRun: 2500 });
    expect(r.deleted).toBe(2500);
    expect(w.txs).toHaveLength(3);
    expect(w.txs[2].$executeRaw.mock.calls[0][2]).toBe(500);
  });

  it('stops when the lock is not obtained', async () => {
    process.env.TELEMETRY_RETENTION_DAYS = '30';
    const w = world([1000, 1000], [false]);
    await expect(w.svc.run(new Date(), { pauseMs: 0 })).resolves.toEqual({ locked: false, deleted: 0 });
    expect(w.txs).toHaveLength(1);
    expect(w.txs[0].$executeRaw).not.toHaveBeenCalled();
  });

  it('a failure in batch N keeps batches 1..N-1 and is logged through describeError', async () => {
    process.env.TELEMETRY_RETENTION_DAYS = '30';
    const err = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const w = world([1000, 1000, new Error('boom postgres://u:pw@h/db'), 1000]);
    const r = await w.svc.run(new Date(), { pauseMs: 0 });
    expect(r).toEqual({ locked: true, deleted: 2000, failed: true });
    expect(w.txs).toHaveLength(3);
    expect(String(err.mock.calls[0][0])).toContain('after 2000 rows');
    expect(String(err.mock.calls[0][0])).not.toContain('pw@');
  });
});

describe('nextRunDelayMs', () => {
  const H = 3_600_000;
  it('before 22:00 UTC: runs the same day', () => {
    expect(nextRunDelayMs(new Date('2026-12-20T20:00:00Z'), 0)).toBe(2 * H);
  });
  it('after 22:00 UTC: runs the next day', () => {
    expect(nextRunDelayMs(new Date('2026-12-20T23:00:00Z'), 0)).toBe(23 * H);
  });
  it('adds 0..30 min of jitter', () => {
    expect(nextRunDelayMs(new Date('2026-12-20T20:00:00Z'), 0.999)).toBeLessThan(2 * H + 30 * 60_000);
    expect(nextRunDelayMs(new Date('2026-12-20T20:00:00Z'), 0.5)).toBe(2 * H + 15 * 60_000);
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
