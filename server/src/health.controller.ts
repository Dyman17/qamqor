import { Controller, Get, Logger, Res } from '@nestjs/common';
import type { Response } from 'express';
import { PrismaService } from './prisma/prisma.service';
import { describeError } from './common/redact';

export const READINESS_TIMEOUT_MS = 5000;
/** A probe result is reused for this long, so a flood of probes cannot pile up database queries. */
export const READINESS_CACHE_MS = 10_000;

/** Readiness: the database answers `SELECT 1` within 5 s. `/health` (AppController) stays a static liveness probe. */
@Controller()
export class HealthController {
  private readonly logger = new Logger('Health');
  /** Last probe result, so the log only records state changes. */
  private lastReady: boolean | undefined;
  private cached?: { ok: boolean; at: number };
  private inflight?: Promise<boolean>;

  constructor(private readonly prisma: PrismaService) {}

  @Get('health/ready')
  async getReady(@Res({ passthrough: true }) res: Response): Promise<{ status: 'ready' | 'not_ready' }> {
    const ok = await this.check();
    if (ok) return { status: 'ready' };
    res.status(503);
    return { status: 'not_ready' };
  }

  private check(): Promise<boolean> {
    if (this.cached && Date.now() - this.cached.at < READINESS_CACHE_MS) return Promise.resolve(this.cached.ok);
    if (!this.inflight) {
      this.inflight = this.probe()
        .then((ok) => {
          this.cached = { ok, at: Date.now() };
          return ok;
        })
        .finally(() => {
          this.inflight = undefined;
        });
    }
    return this.inflight;
  }

  private async probe(): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.prisma.$queryRaw`SELECT 1`,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('readiness check timed out')), READINESS_TIMEOUT_MS);
        }),
      ]);
      if (this.lastReady === false) this.logger.log('database is reachable again');
      this.lastReady = true;
      return true;
    } catch (e) {
      // Details go to the log only (redacted, once per outage), never into the response.
      if (this.lastReady !== false) this.logger.error(`not ready: ${describeError(e)}`);
      this.lastReady = false;
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
