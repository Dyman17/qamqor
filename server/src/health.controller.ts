import { Controller, Get, Logger, Res } from '@nestjs/common';
import type { Response } from 'express';
import { PrismaService } from './prisma/prisma.service';

export const READINESS_TIMEOUT_MS = 5000;

/** Readiness: the database answers `SELECT 1` within 5 s. `/health` (AppController) stays a static liveness probe. */
@Controller()
export class HealthController {
  private readonly logger = new Logger('Health');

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
      return { status: 'ready' };
    } catch (e) {
      // Details go to the log only, never into the response.
      this.logger.error(`not ready: ${(e as Error)?.name ?? 'Error'}: ${String((e as Error)?.message ?? '').slice(0, 200)}`);
      res.status(503);
      return { status: 'not_ready' };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
