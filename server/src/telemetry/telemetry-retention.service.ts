import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { loadAppConfig } from '../config/config';

/** Postgres advisory lock key: only one server instance runs the cleanup at a time (offline watcher uses 727301). */
export const TELEMETRY_RETENTION_LOCK_KEY = 727302;
export const RETENTION_BATCH_SIZE = 1000;
/** Upper bound of rows deleted by one run; the next night continues. */
export const RETENTION_MAX_PER_RUN = 200_000;
export const RETENTION_BATCH_PAUSE_MS = 200;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Transaction timeout: 200 batches x (delete + pause) fits easily. */
const RUN_TX_TIMEOUT_MS = 15 * 60_000;

/**
 * Nightly cleanup of old `telemetry` rows (TELEMETRY_RETENTION_DAYS, 0 = off, the default).
 * Nothing else references `telemetry` (no FK points at it: alerts and signals keep their own data), so a plain
 * delete is safe. Rows are removed oldest first in batches, with a pause between batches, under an advisory lock.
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
    // Staggered start: 5..65 min after boot, then every 24 h, so instances and deploys do not all fire at once.
    const delay = 5 * 60_000 + Math.floor(Math.random() * 60 * 60_000);
    this.startTimer = setTimeout(() => {
      this.runSafely();
      this.dailyTimer = setInterval(() => this.runSafely(), DAY_MS);
      this.dailyTimer.unref();
    }, delay);
    this.startTimer.unref();
    this.logger.log(`telemetry retention on: ${cfg.telemetryRetentionDays} days`);
  }

  onModuleDestroy() {
    if (this.startTimer) clearTimeout(this.startTimer);
    if (this.dailyTimer) clearInterval(this.dailyTimer);
  }

  private runSafely() {
    this.run().catch((e) => this.logger.error(`telemetry retention failed: ${(e as Error)?.message}`));
  }

  /** One pass. Returns whether the lock was obtained and how many rows were deleted. */
  async run(
    now: Date = new Date(),
    opts: { pauseMs?: number; batchSize?: number; maxPerRun?: number } = {},
  ): Promise<{ locked: boolean; deleted: number }> {
    const days = loadAppConfig(process.env).telemetryRetentionDays;
    if (days <= 0 || this.running) return { locked: false, deleted: 0 };
    const pauseMs = opts.pauseMs ?? RETENTION_BATCH_PAUSE_MS;
    const batchSize = opts.batchSize ?? RETENTION_BATCH_SIZE;
    const maxPerRun = opts.maxPerRun ?? RETENTION_MAX_PER_RUN;
    const cutoff = new Date(now.getTime() - days * DAY_MS);
    this.running = true;
    try {
      const out = await this.prisma.$transaction(
        async (tx) => {
          const res = await tx.$queryRaw<Array<{ locked: boolean }>>`SELECT pg_try_advisory_xact_lock(${TELEMETRY_RETENTION_LOCK_KEY}::bigint) AS locked`;
          if (!res?.[0]?.locked) return { locked: false, deleted: 0 };
          let deleted = 0;
          while (deleted < maxPerRun) {
            const limit = Math.min(batchSize, maxPerRun - deleted);
            const n = Number(
              await tx.$executeRaw`DELETE FROM "telemetry" WHERE "id" IN (SELECT "id" FROM "telemetry" WHERE "timestamp" < ${cutoff} ORDER BY "timestamp" ASC LIMIT ${limit})`,
            );
            deleted += n;
            if (n < limit) break;
            if (pauseMs > 0) await new Promise((r) => setTimeout(r, pauseMs));
          }
          return { locked: true, deleted };
        },
        { timeout: RUN_TX_TIMEOUT_MS, maxWait: 10_000 },
      );
      if (out.locked) this.logger.log(`telemetry retention: deleted ${out.deleted} rows older than ${cutoff.toISOString()}`);
      return out;
    } finally {
      this.running = false;
    }
  }
}
