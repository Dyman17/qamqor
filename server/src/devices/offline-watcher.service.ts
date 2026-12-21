import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AlertsService, resolveProtectionWeakAlerts } from '../alerts/alerts.service';
import { loadAppConfig } from '../config/config';
import { AUTO_RESET_DATA, leaveGpsManual } from './control-mode';
import { Outage, collarSilenceMs, deviceOfflineThresholdSec, fromProcessEnv, gatewayOfflineAfterSec, transportIntervals } from './intervals';

/** An unclaimed device with no ping for this long is removed. */
export const UNCLAIMED_TTL_DAYS = 7;

/** Postgres advisory lock key: only one server instance runs a tick at a time. */
export const OFFLINE_WATCHER_LOCK_KEY = 727301;

interface GatewayState {
  /** Finished outages of the base (heartbeat gaps longer than the offline threshold). */
  outages: Outage[];
  /** Start (ms) of the outage that is going on: the base's last heartbeat; null while the base is up. */
  openFrom: number | null;
}

/**
 * Raises DEVICE_OFFLINE for collars of animals that have been silent for longer than
 * OFFLINE_AFTER_MISSED_PINGS x NORMAL_PING_INTERVAL_SEC. Plain setInterval, disabled in tests.
 * Alert creation is idempotent (partial unique index), so a missed lock cannot duplicate alerts.
 * Collars that never pinged are not alerted (nothing was lost); they show as OFFLINE in the list.
 */
@Injectable()
export class OfflineWatcherService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OfflineWatcherService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly alerts: AlertsService,
  ) {}

  onModuleInit() {
    const cfg = loadAppConfig(process.env);
    if (!cfg.schedulerEnabled) {
      this.logger.log('Offline watcher disabled');
      return;
    }
    this.timer = setInterval(() => {
      this.tick().catch((e) => this.logger.error(`offline watcher tick failed: ${e?.message}`));
      this.purgeUnclaimed().catch((e) => this.logger.error(`unclaimed purge failed: ${e?.message}`));
      this.expireControlModes().catch((e) => this.logger.error(`control mode expiry failed: ${e?.message}`));
    }, cfg.offlineCheckIntervalSec * 1000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * MANUAL / GPS_MANUAL collars without operator activity for CONTROL_MODE_TTL_MIN go back to AUTO and the
   * manual point is cleared (a forgotten manual mode must not leave an animal without automatic signals).
   * The telemetry path also does this lazily on the next ping of the collar.
   */
  async expireControlModes(now: Date = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - loadAppConfig(process.env).controlModeTtlMin * 60_000);
    const lapsed = { OR: [{ controlActivityAt: { lt: cutoff } }, { controlActivityAt: null }] };
    const rows = await this.prisma.device.findMany({
      where: { controlMode: { not: 'AUTO' }, isSimulated: false, ...lapsed },
      select: { id: true, deviceId: true, controlMode: true, animalId: true },
    });
    let n = 0;
    for (const d of rows) {
      const r = await this.prisma.device.updateMany({
        where: { id: d.id, controlMode: d.controlMode, ...lapsed },
        data: AUTO_RESET_DATA,
      });
      if (r.count !== 1) continue;
      n++;
      if (d.controlMode === 'GPS_MANUAL' && d.animalId) await leaveGpsManual(this.prisma, d.deviceId, d.animalId);
    }
    return n;
  }

  /** Deletes never-claimed devices (and, by cascade, their telemetry) silent for UNCLAIMED_TTL_DAYS. */
  async purgeUnclaimed(now: Date = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - UNCLAIMED_TTL_DAYS * 24 * 3600_000);
    const r = await this.prisma.device.deleteMany({
      where: {
        farmId: null,
        isSimulated: false,
        OR: [{ lastHeartbeatAt: { lt: cutoff } }, { lastHeartbeatAt: null, createdAt: { lt: cutoff } }],
      },
    });
    return r.count;
  }

  /**
   * Bases: a heartbeat older than GATEWAY_HEARTBEAT_INTERVAL_SEC x GATEWAY_OFFLINE_AFTER_MISSED raises one
   * GATEWAY_OFFLINE per base (the offlineSince flag is claimed with a compare-and-set, the alert is idempotent).
   * Returns, per base, its finished outages and the one that is going on (for the silence of the collars behind it).
   */
  private async checkGateways(tx: any, now: Date): Promise<Map<string, GatewayState>> {
    const out = new Map<string, GatewayState>();
    if (!tx.gateway) return out;
    const afterMs = gatewayOfflineAfterSec(fromProcessEnv) * 1000;
    const rows: any[] = await tx.gateway.findMany({ where: { revokedAt: null, lastHeartbeatAt: { not: null } } });
    for (const g of rows) {
      const last = new Date(g.lastHeartbeatAt).getTime();
      const down = now.getTime() - last > afterMs;
      out.set(g.id, {
        outages: (Array.isArray(g.outages) ? g.outages : [])
          .map((o: any) => ({ from: new Date(o.from).getTime(), to: new Date(o.to).getTime() }))
          .filter((o: Outage) => Number.isFinite(o.from) && Number.isFinite(o.to)),
        openFrom: down ? last : null,
      });
      if (!down || g.offlineSince) continue;
      const claimed = await tx.gateway.updateMany({
        where: { id: g.id, offlineSince: null, lastHeartbeatAt: { lt: new Date(now.getTime() - afterMs) } },
        data: { offlineSince: now },
      });
      if (claimed.count === 1) {
        await this.alerts.triggerGatewayOffline({ farmId: g.farmId, gatewayId: g.id, gatewayName: g.name, lastHeartbeatAt: new Date(g.lastHeartbeatAt) }, tx);
      }
    }
    return out;
  }

  /** Radio commands past their TTL become EXPIRED even when no collar or base talks to the server. */
  private async commandsExpire(tx: any, now: Date): Promise<void> {
    if (!tx.deviceCommand?.updateMany) return;
    await tx.deviceCommand.updateMany({
      where: { status: { in: ['PENDING', 'SENT'] }, seq: { not: null }, expiresAt: { lt: now } },
      data: { status: 'EXPIRED' },
    });
  }

  /**
   * One pass. Returns whether the lock was obtained and how many stale collars were handled.
   * The periodic pass never touches simulated (demo) collars: their silence is staged by the demo
   * modes, which call this with `deviceIds` to run the real offline logic for exactly those collars.
   */
  async tick(
    now: Date = new Date(),
    opts: { deviceIds?: string[] } = {},
  ): Promise<{ locked: boolean; stale: number }> {
    if (this.running) return { locked: false, stale: 0 };
    this.running = true;
    try {
      const cutoff = new Date(now.getTime() - loadAppConfig(process.env).offlineThresholdSec * 1000);
      return await this.prisma.$transaction(
        async (tx) => {
          const res = await tx.$queryRaw<Array<{ locked: boolean }>>`SELECT pg_try_advisory_xact_lock(${OFFLINE_WATCHER_LOCK_KEY}::bigint) AS locked`;
          if (!res?.[0]?.locked) return { locked: false, stale: 0 };

          // hardware-v1: bases first. A base without heartbeat raises GATEWAY_OFFLINE; its collars are then not
          // reported offline (the router is down, not the animals) until the base is back and they stay silent.
          const gateways = await this.checkGateways(tx, now);

          const candidates = await tx.device.findMany({
            where: {
              farmId: { not: null },
              animalId: { not: null },
              lastHeartbeatAt: { not: null, lt: cutoff },
              ...(opts.deviceIds ? { deviceId: { in: opts.deviceIds } } : { isSimulated: false }),
            },
            include: { animal: { select: { id: true, name: true, isDemo: true } } },
          });
          // Per-collar threshold (3 x the interval last issued, LoRa: 3 x LORA_NORMAL). Behind a base the silence does not count
          // the time the BASE was down (it could not hear the collar) but at most GATEWAY_SUPPRESS_MAX_SEC of it, see collarSilenceMs:
          // a short outage raises nothing for healthy collars, a dead or flapping base cannot hide a lost one for ever.
          const capMs = transportIntervals(fromProcessEnv).gatewaySuppressMax * 1000;
          const stale = candidates.filter((d: any) => {
            const lastSeen = new Date(d.lastHeartbeatAt).getTime();
            const gw = d.lastTransport === 'LORA' && d.lastGatewayId ? gateways.get(d.lastGatewayId) : undefined;
            const silent = gw ? collarSilenceMs(lastSeen, now.getTime(), gw.outages, gw.openFrom, capMs) : now.getTime() - lastSeen;
            return silent > deviceOfflineThresholdSec(d, fromProcessEnv) * 1000;
          });
          // Collars that already have an open (ACTIVE or ACKNOWLEDGED) offline alert are skipped.
          // All writes go through `tx`: the lock transaction owns the connection, so using the
          // shared client here would deadlock with connection_limit=1.
          const keys = stale.filter((d) => d.animal).map((d) => `DEVICE_OFFLINE:${d.animal!.id}`);
          const open = keys.length
            ? await tx.alert.findMany({
                where: { dedupeKey: { in: keys }, status: { in: ['ACTIVE', 'ACKNOWLEDGED'] } },
                select: { dedupeKey: true },
              })
            : [];
          const openKeys = new Set(open.map((o) => o.dedupeKey));
          for (const d of stale) {
            if (!d.animal || !d.farmId || !d.lastHeartbeatAt) continue;
            if (openKeys.has(`DEVICE_OFFLINE:${d.animal.id}`)) continue;
            await this.alerts.triggerDeviceOffline(
              {
                farmId: d.farmId,
                animalId: d.animal.id,
                animalName: d.animal.name,
                deviceId: d.deviceId,
                lastSeenAt: d.lastHeartbeatAt,
                isDemo: !!d.animal.isDemo,
              },
              tx,
            );
          }
          // The stored status follows the alert: the telemetry path re-checks (and closes) the offline alert
          // only for a device that is marked OFFLINE, so it does not query alerts on every ping.
          if (stale.length) {
            await tx.device.updateMany({
              // lastHeartbeatAt guard: a heartbeat that arrived after findMany must not be overwritten.
              where: { id: { in: stale.map((d) => d.id) }, status: { not: 'OFFLINE' }, lastHeartbeatAt: { lt: cutoff } },
              data: { status: 'OFFLINE' },
            });
            // DEVICE_OFFLINE now covers these collars: their open PROTECTION_WEAK alert (by farm and collar) is closed with the transition.
            await resolveProtectionWeakAlerts(tx, stale.filter((d) => d.status !== 'OFFLINE' && d.farmId).map((d) => ({ farmId: d.farmId as string, deviceId: d.deviceId })));
          }
          if (!opts.deviceIds) await this.commandsExpire(tx, now);
          return { locked: true, stale: stale.length };
        },
        { timeout: 20_000 },
      );
    } finally {
      this.running = false;
    }
  }
}
