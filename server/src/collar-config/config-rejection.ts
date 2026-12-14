import { PrismaService } from '../prisma/prisma.service';
import { AlertsService } from '../alerts/alerts.service';

/** CONFIG_ACK status 1..4 (esp/core/qc_lora.h CfgAckStatus) as the public reason. */
export type CfgRejectReason = 'CRC' | 'LENGTH' | 'GEOMETRY' | 'VERSION';
export const CFG_REJECT_REASONS: Record<number, CfgRejectReason> = { 1: 'CRC', 2: 'LENGTH', 3: 'GEOMETRY', 4: 'VERSION' };

/** A transient refusal (CRC / LENGTH: a damaged transfer) may be retried; GEOMETRY and VERSION are decisions of the collar and are not. */
export const CFG_REJECT_RETRYABLE: ReadonlySet<CfgRejectReason> = new Set(['CRC', 'LENGTH']);
/** Cooldown before the base is told about a CRC / LENGTH-rejected version again: one transfer costs about 6.4 s of base airtime (lora-protocol.md). */
export const CFG_REJECT_RETRY_MS = 15 * 60_000;
/**
 * REJECTED_VERSION: the collar holds a HIGHER version than the server issued (a restored database, a swapped base record). When it
 * tells us its version we issue one above it, but only if it is within this distance of the issued one: a larger or absurd value
 * (a corrupted or forged report) must not burn the uint32 counter, so that case is left visible as rejected.
 */
export const CFG_RESYNC_MAX_JUMP = 1000;
/** Marks cfgBlobHash after a resync: matches no plan hash, so the next resolve issues a fresh version above the new base. */
export const CFG_RESYNC_HASH = 'RESYNC';

export interface CfgRejection {
  version: number;
  reason: CfgRejectReason;
  at: string;
}

const PREFIX = 'CONFIG_STALE:';
export const configRejectionKey = (deviceId: string, version: number, reason: CfgRejectReason) => `${PREFIX}${deviceId}:${version}:${reason}`;

/** `CONFIG_STALE:<deviceId>:<version>:<reason>` -> its parts (the plain `CONFIG_STALE:<deviceId>` key is not a rejection). */
export function parseRejectionKey(deviceId: string, key: string | null | undefined): { version: number; reason: CfgRejectReason } | null {
  if (!key || !key.startsWith(`${PREFIX}${deviceId}:`)) return null;
  const m = /^(\d{1,10}):(CRC|LENGTH|GEOMETRY|VERSION)$/.exec(key.slice(PREFIX.length + deviceId.length + 1));
  return m ? { version: Number(m[1]), reason: m[2] as CfgRejectReason } : null;
}

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/**
 * The rejection of the device's CURRENT issued version, or null. Stored without a migration: no JSON column of Device is free (it has
 * none), so it is derived from the CONFIG_STALE alert rows of the device whatever their status (the farmer acknowledging or resolving
 * an alert does not erase the fact). It disappears by itself when a newer version is issued (the alert names another version) or
 * the collar confirmed this one (cfgAckVersion >= version). `rows` must be newest first.
 */
export function rejectionOf(d: any, rows: Array<{ dedupeKey?: string | null; createdAt?: any }>): CfgRejection | null {
  const version = num(d.cfgVersion);
  if (version === null || version <= 0) return null;
  const applied = num(d.cfgAckVersion);
  if (applied !== null && applied >= version) return null;
  for (const r of rows) {
    const p = parseRejectionKey(d.deviceId, r.dedupeKey);
    if (p && p.version === version) return { version, reason: p.reason, at: new Date(r.createdAt).toISOString() };
  }
  return null;
}

/** One query for all given devices (no N+1): deviceId -> its current rejection. */
export async function loadRejections(prisma: PrismaService | any, devices: any[]): Promise<Map<string, CfgRejection | null>> {
  const out = new Map<string, CfgRejection | null>();
  const ids = devices.filter((d) => d?.deviceId && (num(d.cfgVersion) ?? 0) > 0).map((d) => d.deviceId as string);
  if (!ids.length) return out;
  const rows: any[] = await prisma.alert.findMany({
    where: { deviceId: { in: ids }, type: 'CONFIG_STALE', dedupeKey: { startsWith: PREFIX } },
    orderBy: [{ createdAt: 'desc' }],
  });
  const by = new Map<string, any[]>();
  for (const r of rows) (by.get(r.deviceId) ?? by.set(r.deviceId, []).get(r.deviceId)!).push(r);
  for (const d of devices) if (d?.deviceId) out.set(d.deviceId, rejectionOf(d, by.get(d.deviceId) ?? []));
  return out;
}

export interface RejectionInput {
  /** The attempted version (ackCfg). */
  version: number;
  /** CONFIG_ACK status 1..4. */
  status: number;
  /** The version the collar says it runs (cfgVersion of the same packet / entry), for REJECTED_VERSION. */
  reportedVersion?: number;
}

/**
 * Records a collar's refusal of a config. Only a refusal of the version the server CURRENTLY issues, and not yet confirmed, counts:
 * everything else (an older, a never issued, an already applied version) is ignored. It runs under the device row lock, the same one
 * issuing a version takes, so it is serialised with a concurrent new version (then the old refusal is ignored) and with a confirmation
 * (an UPDATE of the row waits for the lock, and the caller closes the alert after it). The confirmed version is never touched.
 */
export class ConfigRejectionService {
  constructor(private readonly prisma: PrismaService | any, private readonly alerts: AlertsService) {}

  async record(device: { id: string }, input: RejectionInput): Promise<'RECORDED' | 'RESYNCED' | 'IGNORED'> {
    const reason = CFG_REJECT_REASONS[input.status];
    if (!reason) return 'IGNORED';
    return this.prisma.$transaction(async (tx: any) => {
      await tx.$queryRaw`SELECT id FROM devices WHERE id = ${device.id} FOR UPDATE`;
      const fresh: any = await tx.device.findUnique({ where: { id: device.id }, include: { animal: true } });
      if (!fresh || !fresh.farmId) return 'IGNORED';
      const issued = num(fresh.cfgVersion);
      const applied = num(fresh.cfgAckVersion);
      if (issued === null || issued !== input.version) return 'IGNORED';
      if (applied !== null && applied >= issued) return 'IGNORED';
      const rep = input.reportedVersion;
      if (reason === 'VERSION' && typeof rep === 'number' && rep > issued && rep - issued <= CFG_RESYNC_MAX_JUMP && rep < 0xffffffff) {
        // The collar holds a higher version: raise the issued counter to it; the next resolve issues rep + 1 (also for a clear).
        await tx.device.update({ where: { id: device.id }, data: { cfgVersion: BigInt(rep), cfgBlobHash: CFG_RESYNC_HASH } });
        return 'RESYNCED';
      }
      const cleared = fresh.cfgBlobHash === 'CLEARED';
      await this.alerts.triggerConfigRejected(
        {
          farmId: fresh.farmId, animalId: fresh.animal?.id ?? null, animalName: fresh.animal?.name ?? null, deviceId: fresh.deviceId,
          isDemo: !!fresh.animal?.isDemo, version: issued, reason, cleared,
        },
        tx,
      );
      return 'RECORDED';
    });
  }
}
