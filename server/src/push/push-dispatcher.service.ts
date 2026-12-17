import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PushLocale, PushSender } from './push-sender';

export const PUSH_MAX_ATTEMPTS = 4;
/** Pause before attempt 2, 3, 4 (seconds). */
export const PUSH_BACKOFF_SEC = [2, 5, 10];
/** A row claimed this long ago whose sender never answered (a dead process) is claimable again. */
export const PUSH_CLAIM_STALE_MS = 30_000;
const POLL_MS = 5_000;
const CLEANUP_EVERY_MS = 10 * 60_000;
const FINISHED_KEEP_MS = 24 * 3600_000;
const BATCH = 20;

/**
 * Sends the rows of push_outbox. Safe with several processes: a row is claimed by ONE conditional UPDATE (status and time are in its
 * WHERE), the loser of a race simply gets count 0. Membership, consent, expiry and the state of the alert are checked right before
 * sending. Retries only for temporary provider errors and only inside the row's relevance window.
 */
@Injectable()
export class PushDispatcher implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PushDispatcher.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private again = false;
  private lastCleanup = 0;

  constructor(private readonly prisma: PrismaService, private readonly sender: PushSender, @Optional() private readonly env: Record<string, string | undefined> = process.env) {}

  onModuleInit() {
    if (!this.sender.available) {
      // No sender (FCM not configured): nothing to send, but stale installations still have to be cleaned up.
      if (this.env.SCHEDULER_ENABLED !== 'false') {
        this.timer = setInterval(() => {
          this.cleanup(new Date()).catch((e) => this.logger.warn(`push cleanup failed: ${(e as Error)?.name ?? 'Error'}`));
        }, CLEANUP_EVERY_MS);
        this.timer.unref?.();
      }
      return;
    }
    // Rows left by a previous process are picked up by the first pass.
    this.kick();
    if (this.env.SCHEDULER_ENABLED === 'false') return;
    this.timer = setInterval(() => this.kick(), POLL_MS);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Wakes the dispatcher at once without blocking the caller. */
  kick(): void {
    if (!this.sender.available) return;
    setImmediate(() => {
      this.drain().catch((e) => this.logger.warn(`push dispatcher pass failed: ${(e as Error)?.name ?? 'Error'}`));
    });
  }

  /** One full pass (loops while there is claimable work). Returns the number of rows handled. Public for tests. */
  async drain(now: () => Date = () => new Date()): Promise<number> {
    if (this.running) {
      this.again = true;
      return 0;
    }
    this.running = true;
    let handled = 0;
    try {
      do {
        this.again = false;
        for (;;) {
          const ids = await this.claim(now());
          if (ids.length === 0) break;
          for (const id of ids) {
            await this.handle(id, now());
            handled++;
          }
        }
      } while (this.again);
      if (now().getTime() - this.lastCleanup >= CLEANUP_EVERY_MS) {
        this.lastCleanup = now().getTime();
        await this.cleanup(now());
      }
    } finally {
      this.running = false;
    }
    return handled;
  }

  private claimable(now: Date) {
    const stale = new Date(now.getTime() - PUSH_CLAIM_STALE_MS);
    return [
      { status: 'PENDING', nextAttemptAt: { lte: now }, expiresAt: { gt: now } },
      { status: 'SENDING', claimedAt: { lt: stale } },
    ];
  }

  /** Claims up to BATCH rows, each by a conditional UPDATE; the ones another process took are skipped. */
  async claim(now: Date): Promise<string[]> {
    const cands: Array<{ id: string }> = await this.prisma.pushOutbox.findMany({
      where: { OR: this.claimable(now) },
      orderBy: { createdAt: 'asc' },
      take: BATCH,
      select: { id: true },
    });
    const got: string[] = [];
    for (const c of cands) {
      const r = await this.prisma.pushOutbox.updateMany({
        where: { id: c.id, OR: this.claimable(now) },
        data: { status: 'SENDING', claimedAt: now, attempts: { increment: 1 } },
      });
      if (r.count === 1) got.push(c.id);
    }
    return got;
  }

  private async finish(id: string, status: 'SENT' | 'SKIPPED' | 'FAILED', code: string | null, now: Date) {
    await this.prisma.pushOutbox.updateMany({ where: { id, status: 'SENDING' }, data: { status, finishedAt: now, lastError: code } });
  }

  private async handle(id: string, now: Date): Promise<void> {
    const row: any = await this.prisma.pushOutbox.findUnique({ where: { id } });
    if (!row || row.status !== 'SENDING') return;
    if (row.expiresAt.getTime() <= now.getTime()) return this.finish(id, 'SKIPPED', 'EXPIRED', now);

    // The alert must still be an open real breach.
    const alert: any = await this.prisma.alert.findUnique({ where: { id: row.alertId }, select: { id: true, farmId: true, type: true, status: true, isDemo: true } });
    if (!alert || alert.type !== 'GEOFENCE_BREACH' || alert.isDemo || (alert.status !== 'ACTIVE' && alert.status !== 'ACKNOWLEDGED')) {
      return this.finish(id, 'SKIPPED', 'ALERT_CLOSED', now);
    }

    const inst: any = await this.prisma.pushInstallation.findUnique({ where: { id: row.installationId } });
    if (!inst) return this.finish(id, 'SKIPPED', 'NO_SUBSCRIPTION', now);
    if (!inst.consent || inst.expiresAt.getTime() <= now.getTime() || inst.farmId !== alert.farmId) return this.finish(id, 'SKIPPED', 'NOT_SUBSCRIBED', now);

    // Membership and credentials are re-checked right before sending: a removed member or a changed password gets nothing.
    const member = await this.prisma.farmMember.findUnique({ where: { userId_farmId: { userId: inst.userId, farmId: inst.farmId } }, select: { id: true } });
    const user: any = member ? await this.prisma.user.findUnique({ where: { id: inst.userId }, select: { passwordChangedAt: true } }) : null;
    if (!member || !user || (user.passwordChangedAt && user.passwordChangedAt.getTime() >= inst.registeredAt.getTime())) {
      await this.prisma.pushInstallation.deleteMany({ where: { id: inst.id } }); // also removes this row (cascade)
      return;
    }

    const ttlSec = Math.max(1, Math.floor((row.expiresAt.getTime() - now.getTime()) / 1000));
    let result;
    try {
      result = await this.sender.send({
        token: inst.token,
        locale: (inst.locale === 'kk' ? 'kk' : 'ru') as PushLocale,
        alertId: alert.id,
        farmId: alert.farmId,
        tag: `breach-${alert.id}`,
        ttlSec,
      });
    } catch {
      result = { ok: false as const, kind: 'temporary' as const, code: 'SENDER_THREW' };
    }

    if (result.ok) return this.finish(id, 'SENT', null, now);
    if (result.kind === 'invalid-token') {
      await this.prisma.pushInstallation.deleteMany({ where: { id: inst.id } }); // the dead subscription and its rows go away
      return;
    }
    if (result.kind === 'temporary' && row.attempts < PUSH_MAX_ATTEMPTS) {
      const wait = PUSH_BACKOFF_SEC[Math.min(row.attempts - 1, PUSH_BACKOFF_SEC.length - 1)] * 1000;
      const next = new Date(now.getTime() + wait);
      if (next.getTime() < row.expiresAt.getTime()) {
        await this.prisma.pushOutbox.updateMany({ where: { id, status: 'SENDING' }, data: { status: 'PENDING', nextAttemptAt: next, claimedAt: null, lastError: result.code.slice(0, 64) } });
        return;
      }
    }
    return this.finish(id, 'FAILED', result.code.slice(0, 64), now);
  }

  /** Finished rows older than a day, rows whose window passed without a send, subscriptions that were never renewed. */
  async cleanup(now: Date): Promise<void> {
    await this.prisma.pushOutbox.updateMany({ where: { status: 'PENDING', expiresAt: { lte: now } }, data: { status: 'SKIPPED', finishedAt: now, lastError: 'EXPIRED' } });
    await this.prisma.pushOutbox.deleteMany({ where: { status: { in: ['SENT', 'SKIPPED', 'FAILED'] }, finishedAt: { lt: new Date(now.getTime() - FINISHED_KEEP_MS) } } });
    await this.prisma.pushInstallation.deleteMany({ where: { expiresAt: { lt: now } } });
  }
}
