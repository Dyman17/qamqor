import { ConflictException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { InstallationDto, PutInstallationDto } from './dto/push.dto';
import { installationTtlDays } from './push-config';
import { PushSender } from './push-sender';

@Injectable()
export class PushService {
  constructor(private readonly prisma: PrismaService, private readonly sender: PushSender) {}

  get available(): boolean {
    return this.sender.available === true;
  }

  /**
   * Binds the installation to (the caller, the farm) in ONE transaction:
   *  - the same installation id with another account or farm is replaced, not duplicated;
   *  - the same token under ANOTHER installation id removes that other row first (one device token is delivered to once).
   * A concurrent PUT of the same token under two ids loses the unique index race once and retries.
   */
  async put(userId: string, farmId: string, id: string, dto: PutInstallationDto, env: Record<string, string | undefined> = process.env, now: Date = new Date()): Promise<InstallationDto> {
    const expiresAt = new Date(now.getTime() + installationTtlDays(env) * 86_400_000);
    const data = { userId, farmId, token: dto.token, locale: dto.locale, consent: dto.consent, expiresAt, registeredAt: now };
    let row: any;
    for (let attempt = 0; ; attempt++) {
      try {
        row = await this.prisma.$transaction(async (tx: any) => {
          await tx.pushInstallation.deleteMany({ where: { token: dto.token, NOT: { id } } });
          const existing = await tx.pushInstallation.findUnique({ where: { id }, select: { id: true, userId: true, token: true } });
          // An id owned by another account is not taken over, unless the caller presents the very same device token
          // (a shared phone after a missed logout): the token itself proves the device.
          if (existing && existing.userId !== userId && existing.token !== dto.token) {
            throw new ConflictException({ statusCode: 409, code: 'INSTALLATION_ID_TAKEN', message: 'Этот идентификатор установки уже занят' });
          }
          if (existing) return tx.pushInstallation.update({ where: { id }, data });
          return tx.pushInstallation.create({ data: { id, ...data } });
        });
        break;
      } catch (e: any) {
        if (e?.code === 'P2002' && attempt < 2) continue;
        throw e;
      }
    }
    return { id: row.id, farmId: row.farmId, locale: row.locale, consent: row.consent, expiresAt: row.expiresAt.toISOString(), available: this.available };
  }

  /** Only the owner's own row; idempotent (a missing or foreign id changes nothing and says nothing). */
  async remove(userId: string, id: string): Promise<void> {
    await this.prisma.pushInstallation.deleteMany({ where: { id, userId } });
  }

  /** No more pushes for this user in this farm (member removed). */
  async removeForMember(userId: string, farmId: string): Promise<void> {
    await this.prisma.pushInstallation.deleteMany({ where: { userId, farmId } });
  }
}
