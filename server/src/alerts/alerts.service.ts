import {
  Injectable,
  Logger,
  Optional,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AlertType, AlertSeverity, AlertStatus } from '@qamqor/shared';
import { ALERT_INCLUDE, AlertDto, toAlertDto } from './mappers';
import { Page, PAGE_DEFAULT_LIMIT } from '../common/pagination';
import { PushGate } from '../push/push-gate';
import { enqueueBreachPush } from '../push/push-outbox';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_CURSOR_RE = /^k1\.([0-9a-z]{1,10})\.([0-9A-Za-z_-]{1,40})$/;

/** Opaque, URL-safe cursor: `k1.<createdAt ms, base36>.<id>` (createdAt is TIMESTAMP(3), so ms is exact). */
function encodeAlertCursor(row: { createdAt: Date; id: string }): string {
  return `k1.${row.createdAt.getTime().toString(36)}.${row.id}`;
}

function parseAlertCursor(raw: string): { kind: 'key'; createdAt: Date; id: string } | { kind: 'id'; id: string } {
  const m = KEY_CURSOR_RE.exec(raw);
  if (m) {
    const createdAt = new Date(parseInt(m[1], 36));
    if (!Number.isNaN(createdAt.getTime())) return { kind: 'key', createdAt, id: m[2] };
  } else if (UUID_RE.test(raw)) {
    return { kind: 'id', id: raw };
  }
  throw new BadRequestException('Некорректный курсор страницы');
}

const OPEN_STATUSES = [AlertStatus.ACTIVE, AlertStatus.ACKNOWLEDGED];

/** A breach alert the user resolved is not re-raised for this long while the animal stays outside. */
export const BREACH_RESOLVED_COOLDOWN_MS = 10 * 60_000;
/** A PROTECTION_WEAK alert is raised at most once per collar per this long (open or resolved ones count). */
export const PROTECTION_WEAK_ALERT_COOLDOWN_MS = 24 * 3_600_000;

/** Closes the open PROTECTION_WEAK alerts of the given (farm, collar) pairs. Scoped by farm: another farm's alert of the same code is untouched. */
export async function resolveProtectionWeakAlerts(db: any, pairs: Array<{ farmId: string; deviceId: string }>): Promise<void> {
  if (!pairs.length) return;
  await db.alert.updateMany({
    where: { type: AlertType.PROTECTION_WEAK, status: { in: OPEN_STATUSES }, OR: pairs.map((p) => ({ farmId: p.farmId, deviceId: p.deviceId })) },
    data: { status: AlertStatus.RESOLVED, resolvedAt: new Date() },
  });
}

/** Closes an animal's open DEVICE_OFFLINE, GPS_LOST and PROTECTION_WEAK alerts (collar removed or swapped, animal deleted). */
export async function resolveCollarAlerts(db: any, animalId: string): Promise<void> {
  await db.alert.updateMany({
    where: {
      animalId,
      type: { in: [AlertType.DEVICE_OFFLINE, AlertType.GPS_LOST, AlertType.PROTECTION_WEAK] },
      status: { in: OPEN_STATUSES },
    },
    data: { status: AlertStatus.RESOLVED, resolvedAt: new Date() },
  });
}

@Injectable()
export class AlertsService {
  private readonly logger = new Logger(AlertsService.name);

  /** `push` is absent in tests and wherever push is not wired: the alert path then behaves exactly as before. */
  constructor(private readonly prisma: PrismaService, @Optional() private readonly push?: PushGate) {}

  // ==========================================
  // INGESTION EVENT HANDLERS
  // ==========================================

  /**
   * Creates an ACTIVE alert once per dedupeKey. A partial unique index (see migration
   * 0007_alert_dedupe) makes concurrent creations safe: the loser gets P2002 and the existing
   * alert is returned.
   */
  private async createActiveOnce(data: {
    farmId: string;
    animalId?: string | null;
    deviceId?: string | null;
    gatewayId?: string | null;
    type: AlertType;
    severity: AlertSeverity;
    message: string;
    latitude?: number | null;
    longitude?: number | null;
    dedupeKey: string;
    isDemo?: boolean;
    createdAt?: Date;
  }, db: any = this.prisma) {
    // An ACKNOWLEDGED alert is still "open": the condition has not cleared, so it is not re-raised.
    const open = await db.alert.findFirst({ where: { dedupeKey: data.dedupeKey, status: { in: OPEN_STATUSES } } });
    if (open) return open;
    try {
      return await db.alert.create({ data: { ...data, isDemo: data.isDemo ?? false, status: AlertStatus.ACTIVE } });
    } catch (e: any) {
      // Inside a transaction a failed statement aborts it, so only the shared client can recover here.
      if (e?.code === 'P2002' && db === this.prisma) {
        return this.prisma.alert.findFirst({ where: { dedupeKey: data.dedupeKey, status: AlertStatus.ACTIVE } });
      }
      throw e;
    }
  }

  async triggerGeofenceBreach(data: {
    farmId: string;
    animalId: string;
    animalName: string;
    deviceId: string;
    latitude: number;
    longitude: number;
    isDemo?: boolean;
    /**
     * true = the animal has just crossed the border (it was inside on the previous ping): always a new
     * event. Otherwise (still outside) a breach alert that was resolved less than
     * BREACH_RESOLVED_COOLDOWN_MS ago is not re-created, so a resolved alert does not come back on the next ping.
     */
    freshBreach?: boolean;
    /** Time of the event for a queued (backfill) sample; the alert is stamped with it instead of "now". */
    occurredAt?: Date;
  }) {
    const dedupeKey = `${AlertType.GEOFENCE_BREACH}:${data.animalId}`;
    const existing = await this.prisma.alert.findFirst({
      where: { dedupeKey, status: { in: OPEN_STATUSES } },
    });

    if (existing) {
      this.logger.debug(`Open breach alert already exists for animal ${data.animalId}`);
      return existing;
    }

    if (!data.freshBreach) {
      const recentlyResolved = await this.prisma.alert.findFirst({
        where: {
          animalId: data.animalId,
          type: AlertType.GEOFENCE_BREACH,
          status: AlertStatus.RESOLVED,
          resolvedAt: { gte: new Date(Date.now() - BREACH_RESOLVED_COOLDOWN_MS) },
        },
        select: { id: true },
      });
      if (recentlyResolved) {
        this.logger.debug(`Breach alert for animal ${data.animalId} was resolved recently, not re-raised`);
        return null;
      }
    }

    this.logger.warn(`ALERT: Animal ${data.animalName} (${data.animalId}) exited geofence at [${data.latitude}, ${data.longitude}]`);

    const alertData = {
      farmId: data.farmId,
      animalId: data.animalId,
      deviceId: data.deviceId,
      type: AlertType.GEOFENCE_BREACH,
      severity: AlertSeverity.CRITICAL,
      message: `Животное "${data.animalName}" покинуло границы пастбища! Координаты: ${data.latitude.toFixed(4)}, ${data.longitude.toFixed(4)}`,
      latitude: data.latitude,
      longitude: data.longitude,
      dedupeKey,
      isDemo: data.isDemo,
      ...(data.occurredAt && { createdAt: data.occurredAt }),
    };

    // An urgent push only for a NEW, real, just-happened breach: an explicit fresh flag, not a demo animal, not a queued (history) sample,
    // and push configured. A repeat (the animal is still outside), an existing open alert and a cooldown skip never reach this point
    // with freshBreach, and the code above already returned for them.
    if (this.push?.enabled && data.freshBreach === true && !data.isDemo && !data.occurredAt) {
      try {
        const out = await this.prisma.$transaction(async (tx: any) => {
          // Re-checked inside the transaction: two writers cannot both create the alert and both queue pushes.
          const open = await tx.alert.findFirst({ where: { dedupeKey, status: { in: OPEN_STATUSES } } });
          if (open) return { alert: open, queued: 0 };
          const alert = await tx.alert.create({ data: { ...alertData, isDemo: false, status: AlertStatus.ACTIVE } });
          const queued = await enqueueBreachPush(tx, alert, alert.createdAt ?? new Date());
          return { alert, queued };
        });
        if (out.queued > 0) this.push.wake(); // after the commit; not awaited, never blocks the telemetry answer
        return out.alert;
      } catch (e: any) {
        // The loser of the partial unique index race: the winner's alert (and its pushes) is the one that exists.
        if (e?.code === 'P2002') return this.prisma.alert.findFirst({ where: { dedupeKey, status: AlertStatus.ACTIVE } });
        throw e;
      }
    }

    return this.createActiveOnce(alertData);
  }

  /**
   * A QUEUED (backfill) sample that was outside the border but is OLDER than the animal's current state (a live packet got in first), so it
   * must not touch the live state. It still belongs to the history: one breach alert per episode, stamped with the event time.
   *  - an alert of the same episode already exists (it was open at that time, or it was raised later in the same episode: its time is
   *    moved back to the earlier sample): nothing new;
   *  - the animal is back inside now: the alert is created already RESOLVED (WARNING, not a CRITICAL one that nobody can act on);
   *  - the animal is still outside: a normal ACTIVE alert (deduped against the open one).
   * Samples of one episode arrive in any order, so the episode is delimited by the stored neighbours: a previous stored sample that was
   * also outside means the episode began earlier and has its alert.
   */
  async recordHistoricBreach(data: {
    farmId: string; animalId: string; animalName: string; deviceId: string; latitude: number; longitude: number; isDemo?: boolean; occurredAt: Date;
  }): Promise<'created' | 'active' | 'moved' | 'skipped'> {
    const at = data.occurredAt;
    const prev = await this.prisma.telemetry.findFirst({
      where: { deviceId: data.deviceId, timestamp: { lt: at } },
      orderBy: { timestamp: 'desc' },
      select: { isOutsideGeofence: true },
    });
    if (prev?.isOutsideGeofence) return 'skipped';
    const sameEpisode = await this.prisma.alert.findFirst({
      where: {
        animalId: data.animalId,
        type: AlertType.GEOFENCE_BREACH,
        createdAt: { lte: at },
        OR: [{ resolvedAt: null }, { resolvedAt: { gte: at } }],
      },
      select: { id: true },
    });
    if (sameEpisode) return 'skipped';
    const nextInside = await this.prisma.telemetry.findFirst({
      where: { deviceId: data.deviceId, timestamp: { gt: at }, isOutsideGeofence: false },
      orderBy: { timestamp: 'asc' },
      select: { timestamp: true },
    });
    const later = await this.prisma.alert.findFirst({
      where: {
        animalId: data.animalId,
        type: AlertType.GEOFENCE_BREACH,
        createdAt: { gt: at, ...(nextInside && { lt: new Date(nextInside.timestamp) }) },
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    if (later) {
      await this.prisma.alert.update({ where: { id: later.id }, data: { createdAt: at } });
      return 'moved';
    }
    const live = await this.prisma.animal.findUnique({ where: { id: data.animalId }, select: { isOutsideGeofence: true, lastSeenAt: true } });
    if (live?.isOutsideGeofence) {
      await this.triggerGeofenceBreach({ ...data, freshBreach: true, occurredAt: at });
      return 'active';
    }
    const endedAt = nextInside ? new Date(nextInside.timestamp) : live?.lastSeenAt ? new Date(live.lastSeenAt) : at;
    await this.prisma.alert.create({
      data: {
        farmId: data.farmId,
        animalId: data.animalId,
        deviceId: data.deviceId,
        type: AlertType.GEOFENCE_BREACH,
        severity: AlertSeverity.WARNING,
        status: AlertStatus.RESOLVED,
        resolvedAt: endedAt.getTime() >= at.getTime() ? endedAt : at,
        createdAt: at,
        isDemo: data.isDemo ?? false,
        message: `Животное "${data.animalName}" выходило за границы пастбища (событие из очереди базы, уже завершилось). Координаты: ${data.latitude.toFixed(4)}, ${data.longitude.toFixed(4)}`,
        latitude: data.latitude,
        longitude: data.longitude,
      },
    });
    return 'created';
  }

  /** The fix is too inaccurate to judge the position (zone UNKNOWN). One ACTIVE alert per animal. */
  async triggerGpsLost(data: { farmId: string; animalId: string; animalName: string; deviceId: string; isDemo?: boolean; occurredAt?: Date }) {
    const dedupeKey = `${AlertType.GPS_LOST}:${data.animalId}`;
    const existing = await this.prisma.alert.findFirst({ where: { dedupeKey, status: { in: OPEN_STATUSES } } });
    if (existing) return existing;
    return this.createActiveOnce({
      farmId: data.farmId,
      animalId: data.animalId,
      deviceId: data.deviceId,
      type: AlertType.GPS_LOST,
      severity: AlertSeverity.WARNING,
      message: `Ненадёжный GPS-сигнал у животного "${data.animalName}": положение не определено.`,
      dedupeKey,
      isDemo: data.isDemo,
      ...(data.occurredAt && { createdAt: data.occurredAt }),
    });
  }

  /** A reliable fix is back: close the animal's ACTIVE GPS_LOST alert. */
  async resolveGpsLost(animalId: string) {
    await this.prisma.alert.updateMany({
      where: { animalId, type: AlertType.GPS_LOST, status: { in: OPEN_STATUSES } },
      data: { status: AlertStatus.RESOLVED, resolvedAt: new Date() },
    });
  }

  /** The collar of an animal has been silent longer than the offline threshold. */
  async triggerDeviceOffline(data: {
    farmId: string;
    animalId: string;
    animalName: string;
    deviceId: string;
    lastSeenAt: Date;
    isDemo?: boolean;
  }, db: any = this.prisma) {
    return this.createActiveOnce({
      farmId: data.farmId,
      animalId: data.animalId,
      deviceId: data.deviceId,
      type: AlertType.DEVICE_OFFLINE,
      severity: AlertSeverity.WARNING,
      message: `Нет связи с ошейником ${data.deviceId} (животное "${data.animalName}"). Последний сигнал: ${data.lastSeenAt.toISOString()}.`,
      dedupeKey: `${AlertType.DEVICE_OFFLINE}:${data.animalId}`,
      isDemo: data.isDemo,
    }, db);
  }

  /** The collar pinged again: close ACTIVE DEVICE_OFFLINE alerts and leave a DEVICE_RESTORED note. */
  async restoreDevice(data: { farmId: string; animalId: string; animalName: string; deviceId: string; isDemo?: boolean }) {
    const closed = await this.prisma.alert.updateMany({
      where: { animalId: data.animalId, type: AlertType.DEVICE_OFFLINE, status: { in: OPEN_STATUSES } },
      data: { status: AlertStatus.RESOLVED, resolvedAt: new Date() },
    });
    if (closed.count === 0) return null;
    return this.prisma.alert.create({
      data: {
        farmId: data.farmId,
        animalId: data.animalId,
        deviceId: data.deviceId,
        type: AlertType.DEVICE_RESTORED,
        severity: AlertSeverity.INFO,
        status: AlertStatus.RESOLVED,
        resolvedAt: new Date(),
        isDemo: data.isDemo ?? false,
        message: `Связь с ошейником ${data.deviceId} (животное "${data.animalName}") восстановлена.`,
      },
    });
  }

  /**
   * A daily signal limit suppressed a signal. One alert per animal, level and local day,
   * even if it was acknowledged in the meantime.
   */
  async triggerSignalLimit(data: {
    farmId: string;
    animalId: string;
    animalName: string;
    deviceId: string;
    level: 'SOUND' | 'VIBRATION';
    day: string;
    isDemo?: boolean;
  }) {
    const dedupeKey = `${AlertType.SIGNAL_LIMIT_REACHED}:${data.animalId}:${data.level}:${data.day}`;
    const existing = await this.prisma.alert.findFirst({ where: { dedupeKey } });
    if (existing) return existing;
    const label = data.level === 'SOUND' ? 'звук' : 'вибрация';
    return this.createActiveOnce({
      farmId: data.farmId,
      animalId: data.animalId,
      deviceId: data.deviceId,
      type: AlertType.SIGNAL_LIMIT_REACHED,
      severity: AlertSeverity.WARNING,
      message: `Достигнут суточный лимит сигнала «${label}» для животного "${data.animalName}". Дальнейшие сигналы сегодня подавляются.`,
      dedupeKey,
      isDemo: data.isDemo,
    });
  }

  async resolveGeofenceBreach(data: {
    farmId: string;
    animalId: string;
    animalName: string;
    deviceId: string;
    latitude: number;
    longitude: number;
    isDemo?: boolean;
  }) {
    const activeBreaches = await this.prisma.alert.findMany({
      where: {
        animalId: data.animalId,
        type: AlertType.GEOFENCE_BREACH,
        status: { in: OPEN_STATUSES },
      },
    });

    for (const alert of activeBreaches) {
      await this.prisma.alert.update({
        where: { id: alert.id },
        data: {
          status: AlertStatus.RESOLVED,
          resolvedAt: new Date(),
        },
      });
    }

    if (activeBreaches.length > 0) {
      this.logger.log(`Animal ${data.animalName} returned inside safe pasture.`);
      return this.prisma.alert.create({
        data: {
          farmId: data.farmId,
          animalId: data.animalId,
          deviceId: data.deviceId,
          type: AlertType.GEOFENCE_RETURN,
          severity: AlertSeverity.INFO,
          status: AlertStatus.RESOLVED,
          resolvedAt: new Date(),
          isDemo: data.isDemo ?? false,
          message: `Животное "${data.animalName}" вернулось в безопасную зону пастбища.`,
          latitude: data.latitude,
          longitude: data.longitude,
        },
      });
    }
  }

  // ==========================================
  // hardware-v1: base and collar-link alerts. All are idempotent per dedupeKey (partial unique index of 0007).
  // ==========================================

  /** The base stopped sending heartbeats (all collars behind it are blind). One ACTIVE alert per base. */
  async triggerGatewayOffline(data: { farmId: string; gatewayId: string; gatewayName: string; lastHeartbeatAt: Date }, db: any = this.prisma) {
    return this.createActiveOnce({
      farmId: data.farmId,
      gatewayId: data.gatewayId,
      type: AlertType.GATEWAY_OFFLINE,
      severity: AlertSeverity.CRITICAL,
      message: `Потеряна база «${data.gatewayName}»: состояние её ошейников неизвестно. Последний сигнал базы: ${data.lastHeartbeatAt.toISOString()}.`,
      dedupeKey: `${AlertType.GATEWAY_OFFLINE}:${data.gatewayId}`,
    }, db);
  }

  /** The base is back: close its GATEWAY_OFFLINE alert and leave a GATEWAY_RESTORED note (only if one was open). */
  async resolveGatewayOffline(data: { farmId: string; gatewayId: string; gatewayName: string }) {
    const closed = await this.prisma.alert.updateMany({
      where: { dedupeKey: `${AlertType.GATEWAY_OFFLINE}:${data.gatewayId}`, status: { in: OPEN_STATUSES } },
      data: { status: AlertStatus.RESOLVED, resolvedAt: new Date() },
    });
    if (closed.count === 0) return null;
    return this.prisma.alert.create({
      data: {
        farmId: data.farmId,
        gatewayId: data.gatewayId,
        type: AlertType.GATEWAY_RESTORED,
        severity: AlertSeverity.INFO,
        status: AlertStatus.RESOLVED,
        resolvedAt: new Date(),
        message: `База «${data.gatewayName}» снова на связи.`,
      },
    });
  }

  /**
   * One summary per autonomous episode of a collar (events produced while it had no link). INFO, WARNING when the collar crossed the
   * border meanwhile. An open alert is not duplicated, but a later packet of the same episode that reports a breach raises its severity.
   */
  async triggerCollarAutonomous(data: {
    farmId: string; animalId?: string | null; animalName?: string | null; deviceId: string; signals: number; breaches: number; isDemo?: boolean;
  }) {
    const dedupeKey = `${AlertType.COLLAR_AUTONOMOUS}:${data.deviceId}`;
    const open = await this.prisma.alert.findFirst({ where: { dedupeKey, status: { in: OPEN_STATUSES } } });
    if (open) {
      if (data.breaches > 0 && open.severity !== AlertSeverity.WARNING && open.severity !== AlertSeverity.CRITICAL) {
        await this.prisma.alert.updateMany({
          where: { id: open.id, severity: { in: [AlertSeverity.INFO] } },
          data: { severity: AlertSeverity.WARNING, message: this.autonomousMessage(data) },
        });
      }
      return open;
    }
    return this.createActiveOnce({
      farmId: data.farmId,
      animalId: data.animalId ?? null,
      deviceId: data.deviceId,
      type: AlertType.COLLAR_AUTONOMOUS,
      severity: data.breaches > 0 ? AlertSeverity.WARNING : AlertSeverity.INFO,
      message: this.autonomousMessage(data),
      dedupeKey,
      isDemo: data.isDemo,
    });
  }

  private autonomousMessage(data: { animalName?: string | null; deviceId: string; signals: number; breaches: number }): string {
    const who = data.animalName ? `животное "${data.animalName}"` : 'без животного';
    return `Ошейник ${data.deviceId} (${who}) работал автономно, без связи. За время обрыва: сигналов ${data.signals}, выходов за границу ${data.breaches}.`;
  }

  /** The collar reported `autonomous: false`: the link is back, its COLLAR_AUTONOMOUS alert is closed. */
  async resolveCollarAutonomous(deviceId: string) {
    await this.prisma.alert.updateMany({
      where: { dedupeKey: `${AlertType.COLLAR_AUTONOMOUS}:${deviceId}`, status: { in: OPEN_STATUSES } },
      data: { status: AlertStatus.RESOLVED, resolvedAt: new Date() },
    });
  }

  /** An autonomous episode that is already over when its queued packet arrives: kept as history (RESOLVED), never as an open alert. */
  async recordCollarAutonomousEpisode(data: {
    farmId: string; animalId?: string | null; animalName?: string | null; deviceId: string; signals: number; breaches: number; isDemo?: boolean;
  }) {
    return this.prisma.alert.create({
      data: {
        farmId: data.farmId,
        animalId: data.animalId ?? null,
        deviceId: data.deviceId,
        type: AlertType.COLLAR_AUTONOMOUS,
        severity: data.breaches > 0 ? AlertSeverity.WARNING : AlertSeverity.INFO,
        status: AlertStatus.RESOLVED,
        resolvedAt: new Date(),
        isDemo: data.isDemo ?? false,
        message: this.autonomousMessage(data),
      },
    });
  }

  /** The collar is on the link but did not take its new config within the allowed time. */
  async triggerConfigStale(data: { farmId: string; animalId?: string | null; animalName?: string | null; deviceId: string; isDemo?: boolean }) {
    return this.createActiveOnce({
      farmId: data.farmId,
      animalId: data.animalId ?? null,
      deviceId: data.deviceId,
      type: AlertType.CONFIG_STALE,
      severity: AlertSeverity.WARNING,
      message: `Ошейник ${data.deviceId}${data.animalName ? ` (животное "${data.animalName}")` : ''} на связи, но не подтвердил изменение загона: границы на ошейнике устарели.`,
      dedupeKey: `${AlertType.CONFIG_STALE}:${data.deviceId}`,
      isDemo: data.isDemo,
    });
  }

  /**
   * lora-safety: the collar REFUSED the current config version (CONFIG_ACK status 1..4). Raised at once, deduped per version AND
   * reason (a new version, or another reason, alerts again). The version and reason are part of the key: they are what
   * `geofenceSync.rejection` is derived from (config-rejection.ts), so keep the format.
   */
  async triggerConfigRejected(
    data: { farmId: string; animalId?: string | null; animalName?: string | null; deviceId: string; isDemo?: boolean; version: number; reason: 'CRC' | 'LENGTH' | 'GEOMETRY' | 'VERSION'; cleared: boolean },
    db: any = this.prisma,
  ) {
    const who = `Ошейник ${data.deviceId}${data.animalName ? ` (животное "${data.animalName}")` : ''}`;
    const what = data.cleared
      ? 'Ошейник отклонил снятие загона. Старая граница может оставаться активной.'
      : 'Ошейник отклонил новый загон. Возможно, действует прежняя граница.';
    return this.createActiveOnce({
      farmId: data.farmId,
      animalId: data.animalId ?? null,
      deviceId: data.deviceId,
      type: AlertType.CONFIG_STALE,
      severity: AlertSeverity.WARNING,
      message: `${what} ${who}, версия ${data.version}, причина: ${data.reason}.`,
      dedupeKey: `${AlertType.CONFIG_STALE}:${data.deviceId}:${data.version}:${data.reason}`,
      isDemo: data.isDemo,
    }, db);
  }

  /** Closes the plain CONFIG_STALE alert of the collar and the ones raised for a refusal (`CONFIG_STALE:<device>:<version>:<reason>`). */
  async resolveConfigStale(deviceId: string) {
    const key = `${AlertType.CONFIG_STALE}:${deviceId}`;
    await this.prisma.alert.updateMany({
      where: { OR: [{ dedupeKey: key }, { dedupeKey: { startsWith: `${key}:` } }], status: { in: OPEN_STATUSES } },
      data: { status: AlertStatus.RESOLVED, resolvedAt: new Date() },
    });
  }

  async triggerBatteryLow(data: { farmId: string; animalId?: string | null; animalName?: string | null; deviceId: string; batteryMv: number; isDemo?: boolean }) {
    return this.createActiveOnce({
      farmId: data.farmId,
      animalId: data.animalId ?? null,
      deviceId: data.deviceId,
      type: AlertType.BATTERY_LOW,
      severity: AlertSeverity.WARNING,
      message: `Низкий заряд ошейника ${data.deviceId}${data.animalName ? ` (животное "${data.animalName}")` : ''}: ${data.batteryMv} мВ.`,
      dedupeKey: `${AlertType.BATTERY_LOW}:${data.deviceId}`,
      isDemo: data.isDemo,
    });
  }

  async resolveBatteryLow(deviceId: string) {
    await this.prisma.alert.updateMany({
      where: { dedupeKey: `${AlertType.BATTERY_LOW}:${deviceId}`, status: { in: OPEN_STATUSES } },
      data: { status: AlertStatus.RESOLVED, resolvedAt: new Date() },
    });
  }

  /**
   * PROTECTION_WEAK (WARNING, never a push): the collar reported that it cannot track the fence closely, and the caller has checked that the
   * state held long enough. Everything is scoped by FARM as well as by collar (a collar re-registered in another farm neither hides nor
   * closes the other farm's alert). One open alert per collar; at most one raised per PROTECTION_WEAK_ALERT_COOLDOWN_MS, counted over ALL of
   * its alerts of this type (open or resolved): a small pen that spends the daily GPS budget every day must not become noise.
   * The cheap check (an open alert, by dedupeKey) runs first; the cooldown lookup only when there is none. Returns null when not raised.
   */
  async triggerProtectionWeak(data: { farmId: string; animalId?: string | null; animalName?: string | null; deviceId: string; weakSince: Date; isDemo?: boolean }, now: Date = new Date()) {
    const dedupeKey = `${AlertType.PROTECTION_WEAK}:${data.farmId}:${data.deviceId}`;
    const open = await this.prisma.alert.findFirst({ where: { dedupeKey, status: { in: OPEN_STATUSES } }, select: { id: true } });
    if (open) return null;
    const recent = await this.prisma.alert.findFirst({
      where: { farmId: data.farmId, deviceId: data.deviceId, type: AlertType.PROTECTION_WEAK, createdAt: { gte: new Date(now.getTime() - PROTECTION_WEAK_ALERT_COOLDOWN_MS) } },
      select: { id: true },
    });
    if (recent) return null;
    return this.createActiveOnce({
      farmId: data.farmId,
      animalId: data.animalId ?? null,
      deviceId: data.deviceId,
      type: AlertType.PROTECTION_WEAK,
      severity: AlertSeverity.WARNING,
      message: `Защита ослаблена: ошейник ${data.deviceId}${data.animalName ? ` (животное "${data.animalName}")` : ''} не может точно отслеживать границу с ${data.weakSince.toISOString()} (например, исчерпан суточный запас GPS). Граница контролируется грубее обычного.`,
      dedupeKey,
      isDemo: data.isDemo,
    });
  }

  /** A live packet reported protectionWeak=false, or the collar went OFFLINE / was released / deleted: the farm's open alert of this collar is closed. */
  async resolveProtectionWeak(farmId: string, deviceId: string, db: any = this.prisma) {
    await resolveProtectionWeakAlerts(db, [{ farmId, deviceId }]);
  }

  // ==========================================
  // QUERY & RESOLUTION APIS
  // ==========================================

  async listAlerts(
    userId: string,
    farmId: string,
    q: { status?: AlertStatus; type?: AlertType; animalId?: string; limit?: number; cursor?: string } = {},
  ): Promise<Page<AlertDto>> {
    const where: any = { farmId };
    if (q.status) where.status = q.status;
    if (q.type) where.type = q.type;
    if (q.animalId) where.animalId = q.animalId;

    const limit = q.limit ?? PAGE_DEFAULT_LIMIT;
    const cur = q.cursor ? parseAlertCursor(q.cursor) : null;
    const rows = await this.prisma.alert.findMany({
      // Keyset: strictly after the last returned row in the order (createdAt desc, id asc). No lookup of the cursor row.
      where: cur?.kind === 'key'
        ? { AND: [where, { OR: [{ createdAt: { lt: cur.createdAt } }, { createdAt: cur.createdAt, id: { gt: cur.id } }] }] }
        : where,
      include: ALERT_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: limit + 1,
      // Legacy cursor (the bare id of the last row), kept for clients that are mid-paging.
      ...(cur?.kind === 'id' && { cursor: { id: cur.id }, skip: 1 }),
    });
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const items = page.map(toAlertDto);
    return { items, nextCursor: hasMore && page.length ? encodeAlertCursor(page[page.length - 1]) : null };
  }

  /** One alert of the caller's farm. 404 for a missing or a foreign one (same answer, nothing revealed). */
  async getAlert(farmId: string, alertId: string): Promise<AlertDto> {
    const row = await this.prisma.alert.findFirst({ where: { id: alertId, farmId }, include: ALERT_INCLUDE });
    if (!row) throw new NotFoundException('Оповещение не найдено');
    return toAlertDto(row);
  }

  async updateAlertStatus(
    userId: string,
    farmId: string,
    alertId: string,
    status: AlertStatus,
  ): Promise<AlertDto> {
    if (status !== AlertStatus.ACTIVE) {
      // Atomic guard: the write itself refuses to touch a row that is already closed (RESOLVED must never go back to
      // ACKNOWLEDGED, even against a concurrent auto-resolve) or already in the requested status (idempotent repeat,
      // resolvedAt stays put). Farm isolation is part of the same condition.
      const res = await this.prisma.alert.updateMany({
        where: {
          id: alertId,
          farmId,
          status: status === AlertStatus.RESOLVED ? { not: AlertStatus.RESOLVED } : AlertStatus.ACTIVE,
        },
        data: {
          status,
          isRead: true, // handling an alert marks it as seen
          ...(status === AlertStatus.RESOLVED && { resolvedAt: new Date() }),
        },
      });
      const row = await this.prisma.alert.findFirst({ where: { id: alertId, farmId }, include: ALERT_INCLUDE });
      if (!row) throw new NotFoundException('Оповещение не найдено');
      if (res.count === 0 && row.status !== status) {
        throw new ConflictException('Оповещение уже закрыто, подтвердить его нельзя. Обновите список');
      }
      return toAlertDto(row);
    }

    // Re-activation (ACKNOWLEDGED / RESOLVED -> ACTIVE) is unchanged.
    const alert = await this.prisma.alert.findFirst({
      where: { id: alertId, farmId },
    });

    if (!alert) {
      throw new NotFoundException('Оповещение не найдено');
    }

    try {
      const updated = await this.prisma.alert.update({
        where: { id: alertId },
        data: { status },
        include: ALERT_INCLUDE,
      });
      return toAlertDto(updated);
    } catch (e: any) {
      // Re-activating while another ACTIVE alert of the same kind exists (partial unique index).
      if (e?.code === 'P2002') throw new ConflictException('Для этого животного уже есть активное оповещение такого типа');
      throw e;
    }
  }

  async markAllRead(userId: string, farmId: string): Promise<{ updated: number }> {
    const res = await this.prisma.alert.updateMany({ where: { farmId, isRead: false }, data: { isRead: true } });
    return { updated: res.count };
  }

  async getAlertStats(userId: string, farmId: string) {

    const [activeTotal, activeBreaches, offline] = await Promise.all([
      this.prisma.alert.count({
        where: { farmId, status: AlertStatus.ACTIVE },
      }),
      this.prisma.alert.count({
        where: {
          farmId,
          status: AlertStatus.ACTIVE,
          type: AlertType.GEOFENCE_BREACH,
        },
      }),
      this.prisma.alert.count({
        where: { farmId, status: AlertStatus.ACTIVE, type: AlertType.DEVICE_OFFLINE },
      }),
    ]);

    return {
      activeTotal,
      activeBreaches,
      offline,
    };
  }
}
