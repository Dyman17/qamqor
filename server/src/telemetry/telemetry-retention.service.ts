import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { loadAppConfig } from '../config/config';
import { describeError } from '../common/redact';

/** Postgres advisory lock key: only one server instance deletes at a time (offline watcher uses 727301). */
export const TELEMETRY_RETENTION_LOCK_KEY = 727302;
export const RETENTION_BATCH_SIZE = 1000;
/** Upper bound of rows deleted by one run; the next night continues. */
export const RETENTION_MAX_PER_RUN = 50_000;
export const RETENTION_BATCH_PAUSE_MS = 200;
const DAY_MS = 24 * 60 * 60 * 1000;
/** 03:00 Asia/Almaty (UTC+5, no DST) = 22:00 UTC. */
const RUN_HOUR_UTC = 22;
const JITTER_MS = 30 * 60_000;
/** One batch is a short transaction; this is only a safety net. */
const BATCH_TX_TIMEOUT_MS = 30_000;

/** Milliseconds from `now` to the next 22:00 UTC (03:00 Almaty) plus `rand` (0..1) x 30 min. */
export function nextRunDelayMs(now: Date, rand: number = Math.random()): number {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), RUN_HOUR_UTC);
  const base = next > now.getTime() ? next : next + DAY_MS;
  return base - now.getTime() + Math.floor(rand * JITTER_MS);
}

/**
 * Nightly cleanup of old `telemetry` rows (TELEMETRY_RETENTION_DAYS, 0 = off, the default).
 * Nothing else references `telemetry` (no FK points at it: alerts and signals keep their own data), so a plain
 * delete is safe. Rows are removed oldest first, one short transaction per batch (advisory xact lock + one DELETE),
 * with a pause between batches, so no long transaction holds back autovacuum and a failure keeps earlier batches.
 */
@Injectable()
export class TelemetryRetentionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TelemetryRetentionService.name);
  private startTimer?: NodeJS.Timeout;
  private dailyTimer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    const cfg = loadAppConfig(process.env);
    if (!cfg.schedulerEnabled || cfg.telemetryRetentionDays <= 0) return;
    this.startTimer = setTimeout(() => {
      this.runSafely();
      this.dailyTimer = setInterval(() => this.runSafely(), DAY_MS);
      this.dailyTimer.unref();
    }, nextRunDelayMs(new Date()));
    this.startTimer.unref();
    this.logger.log(`telemetry retention on: ${cfg.telemetryRetentionDays} days, daily at 03:00 Asia/Almaty + up to 30 min`);
  }

  onModuleDestroy() {
    if (this.startTimer) clearTimeout(this.startTimer);
    if (this.dailyTimer) clearInterval(this.dailyTimer);
  }

  private runSafely() {
    this.run().catch((e) => this.logger.error(`telemetry retention failed: ${describeError(e)}`));
  }

  /** One pass. `locked` = the lock was obtained by the last batch tried; `failed` = a batch threw (earlier batches stay deleted). */
  async run(
    now: Date = new Date(),
    opts: { pauseMs?: number; batchSize?: number; maxPerRun?: number } = {},
  ): Promise<{ locked: boolean; deleted: number; failed?: boolean }> {
    const days = loadAppConfig(process.env).telemetryRetentionDays;
    if (days <= 0 || this.running) return { locked: false, deleted: 0 };
    const pauseMs = opts.pauseMs ?? RETENTION_BATCH_PAUSE_MS;
    const batchSize = opts.batchSize ?? RETENTION_BATCH_SIZE;
    const maxPerRun = opts.maxPerRun ?? RETENTION_MAX_PER_RUN;
    const cutoff = new Date(now.getTime() - days * DAY_MS);
    this.running = true;
    let deleted = 0;
    let locked = false;
    let failed = false;
    try {
      while (deleted < maxPerRun) {
        const limit = Math.min(batchSize, maxPerRun - deleted);
        let n: number | null;
        try {
          n = await this.prisma.$transaction(
            async (tx) => {
              const res = await tx.$queryRaw<Array<{ locked: boolean }>>`SELECT pg_try_advisory_xact_lock(${TELEMETRY_RETENTION_LOCK_KEY}::bigint) AS locked`;
              if (!res?.[0]?.locked) return null;
              return Number(
                await tx.$executeRaw`DELETE FROM "telemetry" WHERE "id" IN (SELECT "id" FROM "telemetry" WHERE "timestamp" < ${cutoff} ORDER BY "timestamp" ASC LIMIT ${limit})`,
              );
            },
            { timeout: BATCH_TX_TIMEOUT_MS, maxWait: 10_000 },
          );
        } catch (e) {
          this.logger.error(`telemetry retention batch failed after ${deleted} rows: ${describeError(e)}`);
          failed = true;
          break;
        }
        if (n === null) {
          locked = false;
          break;
        }
        locked = true;
        deleted += n;
        if (n < limit) break;
        if (pauseMs > 0) await new Promise((r) => setTimeout(r, pauseMs));
      }
      if (deleted > 0) this.logger.log(`telemetry retention: deleted ${deleted} rows older than ${cutoff.toISOString()}`);
      return failed ? { locked, deleted, failed } : { locked, deleted };
    } finally {
      this.running = false;
    }
  }
}
