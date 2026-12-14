import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { AlertsService } from '../alerts/alerts.service';
import { CollarConfigService } from '../collar-config/collar-config.service';
import { DeviceCommandsService } from '../devices/device-commands.service';
import { CFG_REJECT_RETRYABLE, CFG_REJECT_RETRY_MS, ConfigRejectionService, loadRejections } from '../collar-config/config-rejection';
import { LiveViewersService } from '../telemetry/live-viewers.service';
import { gatewayOfflineAfterSec, loraNextInterval, transportIntervals } from '../devices/intervals';
import { GatewayPrincipal } from './gateway-auth';
import { AckEntryDto, HeartbeatDto } from './dto/gateway.dto';
import { HEARD_MAX, HEARD_TTL_SEC, UNKNOWN_HEARD_MAX, unknownHeardTtlSec } from './gateways.service';

/** How many finished outages of a base are kept (newest last). */
export const OUTAGES_KEPT = 50;

export interface HeartbeatResponse {
  serverTime: string;
  heartbeatIntervalSec: number;
  /** The oldest outstanding radio command of each collar (QUEUED -> SENT by this very answer). */
  pending: Array<{ code: string; cmdSeq: number; commandId: string; type: string; argument?: number; expiresAt: string }>;
  /** Collars whose config version differs from the one they acknowledged: the base should fetch GET /device/geofence. */
  cfgChanged: Array<{ code: string; cfgVersion: number; clear?: true }>;
  /** What the server would tell each collar of the farm now (LoRa rules), for the base's ACK cache. */
  nextIntervals: Array<{ code: string; sec: number }>;
}

/** Heartbeat of a base: link state, heard collars, commands, config changes, intervals. */
@Injectable()
export class GatewayLinkService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly alerts: AlertsService,
    private readonly collar: CollarConfigService,
    private readonly live: LiveViewersService,
    @Optional() private readonly commandsSvc?: DeviceCommandsService,
  ) {}

  private get commands(): DeviceCommandsService {
    return this.commandsSvc ?? new DeviceCommandsService(this.prisma);
  }

  private env = (k: string): string | undefined => this.config.get<string>(k);

  /**
   * When a CRC / LENGTH-rejected version was last offered to a base again (key: device, version and the rejection time). In memory on
   * purpose: nothing durable is free for it (no migration), and losing it only means one extra, harmless retry after a restart.
   */
  private readonly retryOffered = new Map<string, number>();

  /**
   * The answers of the collars (refusals included), applied BEFORE the commands and cfgChanged are chosen, so the answer to this very
   * heartbeat does not repeat what was just settled. Only collars of the base's own farm; any other code is dropped silently.
   *  - a command answer: DeviceCommandsService.applyAck (status 0 applied, 1..3 REJECTED), same rules as in telemetry;
   *  - a confirmed config version (cfgVersion, or ackCfg with status 0): there is no sample (bootId, seq) in a standalone answer, only
   *    the optional radio boot id of its frame (`bootId`). It confirms ONLY with a bootId that is >= the last accepted telemetry boot
   *    (or when none was accepted yet), only forward and never above what was issued; without a bootId it does not confirm. It never
   *    lowers the confirmed version (a collar that really lost its config is noticed by the next live telemetry packet);
   *  - a refusal of a config (status 1..4): ConfigRejectionService (only the current issued, unconfirmed version counts; a frame of
   *    an older boot than the last telemetry packet is ignored).
   */
  private async applyAcks(entries: AckEntryDto[], own: Map<string, any>, now: Date): Promise<void> {
    const rejections = new ConfigRejectionService(this.prisma, this.alerts);
    for (const e of entries) {
      const d = own.get(e.code);
      if (!d) continue;
      if (e.ackCmd !== undefined) await this.commands.applyAck(d, e.ackCmd, now, e.ackCmdStatus ?? 0);
      const confirmed = e.cfgVersion ?? (e.ackCfgStatus === 0 ? e.ackCfg : undefined);
      // A standalone frame has no sample id, only the radio header boot id. Sample boot ids and frame boot ids come from one persisted
      // counter of the collar, and a lost config is noticed only after a reboot (a HIGHER counter), so a frame of an OLDER boot than the last
      // accepted telemetry packet (lastBootId) may predate the loss and must not restore the confirmation. Without a boot id nothing is known
      // about its age: it does not confirm (the cfgVersion of the next telemetry packet does). The boot check sits in the same conditional
      // UPDATE as "forward only" and "never above the issued one", so a telemetry packet racing it cannot be overtaken.
      if (confirmed !== undefined && e.bootId !== undefined) {
        const r = await this.prisma.device.updateMany({
          where: {
            id: d.id,
            cfgVersion: { gte: BigInt(confirmed) },
            OR: [{ cfgAckVersion: null }, { cfgAckVersion: { lt: BigInt(confirmed) } }],
            AND: [{ OR: [{ lastBootId: null }, { lastBootId: { lte: BigInt(e.bootId) } }] }],
          },
          data: { cfgAckVersion: BigInt(confirmed), cfgAckAt: now },
        });
        if (r.count === 1) {
          const fresh: any = await this.prisma.device.findUnique({ where: { id: d.id }, select: { cfgVersion: true } });
          if (fresh && Number(fresh.cfgVersion) === confirmed) await this.alerts.resolveConfigStale(d.deviceId);
        }
      }
      if (e.ackCfg !== undefined && e.ackCfgStatus !== undefined && e.ackCfgStatus !== 0) {
        await rejections.record(d, { version: e.ackCfg, status: e.ackCfgStatus, reportedVersion: e.cfgVersion, bootId: e.bootId });
      }
      // The snapshot of the farm's devices was read before: refresh what the answer below depends on.
      const fresh: any = await this.prisma.device.findUnique({
        where: { id: d.id },
        select: { cfgVersion: true, cfgBlobHash: true, cfgValidUntil: true, cfgVersionAt: true, cfgAckVersion: true, cfgAckAt: true, pollSecOverride: true },
      });
      if (fresh) Object.assign(d, fresh);
    }
  }

  async heartbeat(gw: GatewayPrincipal, dto: HeartbeatDto, now: Date = new Date()): Promise<HeartbeatResponse> {
    const ti = transportIntervals(this.env);
    const nowMs = now.getTime();
    const acks = dto.acks ?? [];
    // One entry reports ONE operation. Checked before anything is written.
    if (acks.some((e) => (e.ackCmd !== undefined || e.ackCmdStatus !== undefined) && (e.ackCfg !== undefined || e.ackCfgStatus !== undefined))) {
      throw new BadRequestException('acks: an entry reports one operation, a command (ackCmd) or a config (ackCfg), not both');
    }
    const row: any = await this.prisma.gateway.findUnique({ where: { id: gw.id } });

    // The farm's collars: only these can be "heard" or addressed. A reported code of any other farm is dropped
    // silently, and the answer never depends on it.
    const devices: any[] = await this.prisma.device.findMany({
      where: { farmId: gw.farmId, isSimulated: false },
      include: { animal: { include: { activeGeofence: true } } },
      orderBy: { createdAt: 'asc' },
    });
    const own = new Map(devices.filter((d) => d.code).map((d) => [d.code as string, d]));

    // ---- link state ----
    const heardNew = (dto.heard ?? []).filter((h) => own.has(h.code));
    const keepAfter = nowMs - HEARD_TTL_SEC * 1000;
    const heardMap = new Map<string, any>();
    for (const h of Array.isArray(row?.heard) ? row.heard : []) if (new Date(h.lastHeardAt).getTime() > keepAfter && own.has(h.code)) heardMap.set(h.code, h);
    for (const h of heardNew) {
      heardMap.set(h.code, { code: h.code, rssi: h.rssi ?? null, snr: h.snr ?? null, lastHeardAt: new Date(nowMs - (h.ageSec ?? 0) * 1000).toISOString() });
    }
    const heard = [...heardMap.values()].sort((a, b) => (a.lastHeardAt < b.lastHeardAt ? 1 : -1)).slice(0, HEARD_MAX);

    const unknownCut = nowMs - unknownHeardTtlSec(this.env) * 1000;
    const unknownMap = new Map<string, any>();
    for (const u of Array.isArray(row?.unknownHeard) ? row.unknownHeard : []) {
      if (new Date(u.lastHeardAt).getTime() > unknownCut && !own.has(u.code)) unknownMap.set(u.code, u);
    }
    // A code of this farm is not "unknown"; a code of another farm looks exactly like an unclaimed one (codes only).
    for (const code of dto.unknownHeard ?? []) if (!own.has(code)) unknownMap.set(code, { code, lastHeardAt: now.toISOString() });
    const unknownHeard = [...unknownMap.values()].sort((a, b) => (a.lastHeardAt < b.lastHeardAt ? 1 : -1)).slice(0, UNKNOWN_HEARD_MAX);

    // A gap longer than the offline threshold since the previous heartbeat is an outage of the base: remembered (newest last, capped),
    // the watcher leaves it out of the silence of the collars behind the base (up to GATEWAY_SUPPRESS_MAX_SEC).
    const outages: Array<{ from: string; to: string }> = Array.isArray(row?.outages) ? row.outages.slice(-(OUTAGES_KEPT - 1)) : [];
    if (row?.lastHeartbeatAt && nowMs - new Date(row.lastHeartbeatAt).getTime() > gatewayOfflineAfterSec(this.env) * 1000) {
      outages.push({ from: new Date(row.lastHeartbeatAt).toISOString(), to: now.toISOString() });
    }

    await this.prisma.gateway.update({
      where: { id: gw.id },
      data: {
        lastHeartbeatAt: now,
        outages,
        ...(dto.firmwareVersion !== undefined && { firmwareVersion: dto.firmwareVersion }),
        ...(dto.backhaul !== undefined && { backhaul: dto.backhaul }),
        ...(dto.backhaulRssi !== undefined && { backhaulRssi: dto.backhaulRssi }),
        ...(dto.queueDepth !== undefined && { queueDepth: dto.queueDepth }),
        ...(dto.uptimeSec !== undefined && { uptimeSec: dto.uptimeSec }),
        ...(dto.clockSkewMs !== undefined && { clockSkewMs: dto.clockSkewMs }),
        heard,
        unknownHeard,
      },
    });

    // The base is back after GATEWAY_OFFLINE: exactly one request wins the flag and closes the alert.
    const back = await this.prisma.gateway.updateMany({
      where: { id: gw.id, offlineSince: { not: null } },
      data: { offlineSince: null, restoredAt: now },
    });
    if (back.count === 1) await this.alerts.resolveGatewayOffline({ farmId: gw.farmId, gatewayId: gw.id, gatewayName: gw.name });

    // ---- answers of the collars: before the commands and cfgChanged are chosen ----
    await this.applyAcks(acks, own, now);

    // ---- commands ----
    const codes = [...own.keys()];
    const ids = codes.map((c) => own.get(c).deviceId as string);
    await this.commands.expireDue(now, ids);
    const next = await this.commands.nextForDevices(ids, now);
    const pending: HeartbeatResponse['pending'] = [];
    for (const code of codes) {
      const cmd = next.get(own.get(code).deviceId);
      if (!cmd) continue;
      if (!(await this.commands.markSent(cmd, now))) continue; // SENT is persisted before the answer leaves
      const w = DeviceCommandsService.wire(cmd);
      pending.push({ code, cmdSeq: w.seq, commandId: w.id, type: w.type, ...(w.argument !== undefined && { argument: w.argument }), expiresAt: w.expiresAt });
    }

    // ---- config + intervals ----
    const cfgChanged: HeartbeatResponse['cfgChanged'] = [];
    const nextIntervals: HeartbeatResponse['nextIntervals'] = [];
    const lingerSec = this.liveLinger();
    const rejected = await loadRejections(this.prisma, [...own.values()]);
    for (const code of codes) {
      const d = own.get(code);
      const r = await this.collar.resolve(d, nowMs);
      const acked = d.cfgAckVersion === null || d.cfgAckVersion === undefined ? null : Number(d.cfgAckVersion);
      if ((r.hasFence || r.cleared) && acked !== r.version && !this.heldBack(d.deviceId, rejected.get(d.deviceId), r.version, nowMs)) {
        cfgChanged.push({ code, cfgVersion: r.version, ...(r.cleared && { clear: true as const }) });
      }
      const liveNow = this.live.isLive(gw.farmId, lingerSec) && (this.live.liveSince(gw.farmId) === null || this.live.now() - (this.live.liveSince(gw.farmId) as number) < ti.loraLiveMax * 1000);
      nextIntervals.push({
        code,
        sec: loraNextInterval(ti, { gatewayMinSec: gw.minIntervalSec, live: liveNow, outside: !!d.animal?.isOutsideGeofence, pollSecOverride: d.pollSecOverride }),
      });
    }

    return { serverTime: now.toISOString(), heartbeatIntervalSec: ti.heartbeat, pending, cfgChanged, nextIntervals };
  }

  /**
   * A version the collar refused is not offered to the base again on every heartbeat. CRC / LENGTH (a damaged transfer) may be retried
   * once the cooldown since the refusal, or since the last retry offer, has passed; GEOMETRY / VERSION are decisions of the collar
   * and wait for a new version. A rejection of an older version does not matter (a newer one was issued since).
   */
  private heldBack(deviceId: string, rej: { version: number; reason: any; at: string } | null | undefined, issued: number, nowMs: number): boolean {
    if (!rej || rej.version !== issued) return false;
    if (!CFG_REJECT_RETRYABLE.has(rej.reason)) return true;
    const key = `${deviceId}:${rej.version}:${rej.at}`;
    const since = Math.max(new Date(rej.at).getTime(), this.retryOffered.get(key) ?? 0);
    if (nowMs - since < CFG_REJECT_RETRY_MS) return true;
    if (this.retryOffered.size > 1000) this.retryOffered.clear();
    this.retryOffered.set(key, nowMs);
    return false;
  }

  private liveLinger(): number {
    const n = Number(this.config.get<string>('LIVE_LINGER_SEC', '120'));
    return Number.isInteger(n) && n >= 0 ? n : 120;
  }
}
