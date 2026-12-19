import { Controller, Get, Logger, Res } from '@nestjs/common';
import type { Response } from 'express';
import { PrismaService } from './prisma/prisma.service';
import { redactSecrets } from './common/redact';

export const READINESS_TIMEOUT_MS = 5000;

/** Readiness: the database answers `SELECT 1` within 5 s. `/health` (AppController) stays a static liveness probe. */
@Controller()
export class HealthController {
  private readonly logger = new Logger('Health');
  /** Last probe result, so the log only records state changes. */
  private lastReady: boolean | undefined;

  constructor(private readonly prisma: PrismaService) {}

  @Get('health/ready')
  async getReady(@Res({ passthrough: true }) res: Response): Promise<{ status: 'ready' | 'not_ready' }> {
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
      return { status: 'ready' };
    } catch (e) {
      // Details go to the log only (redacted, once per outage), never into the response.
      if (this.lastReady !== false) {
        this.logger.error(redactSecrets(`not ready: ${(e as Error)?.name ?? 'Error'}: ${String((e as Error)?.message ?? '').slice(0, 200)}`));
      }
      this.lastReady = false;
      res.status(503);
      return { status: 'not_ready' };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
