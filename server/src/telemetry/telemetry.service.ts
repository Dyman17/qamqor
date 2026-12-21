import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  NotFoundException,
  Logger,
  MessageEvent,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { GeofenceService } from '../geofences/geofence.service';
import { AlertsService } from '../alerts/alerts.service';
import { DeviceTelemetryDto } from './dto/device-telemetry.dto';
import { DeviceTelemetryResponseDto } from '@qamqor/contracts';
import { DeviceStatus } from '@qamqor/shared';
import { DEVICE_AUTH_ERROR } from '../devices/device-auth.guard';
import { SignalsService } from '../signals/signals.service';
import { smoothHeartRate, computePulseThreat, PulseThreatDto } from '../animals/pulse-analysis';
import { Subject, Observable, Subscription, interval } from 'rxjs';
import { concatMap, filter, map } from 'rxjs/operators';
import type { CollarControlMode, PositionSource } from '@qamqor/shared';
import { isValidBatteryMv } from './battery-range';
import { randomUUID } from 'crypto';
import { PointSource, decideProvenance } from './point-provenance';
import { LiveViewersService, MAX_STREAMS_PER_USER, tooManyStreams } from './live-viewers.service';
import { DEFAULT_SIGNAL_COOLDOWN_SEC } from '../signals/signals.service';
import { AUTO_RESET_DATA, isControlModeExpired, leaveGpsManual } from '../devices/control-mode';
import { CollarConfigService } from '../collar-config/collar-config.service';
import { ConfigRejectionService, loadRejections } from '../collar-config/config-rejection';
import { GatewayPrincipal, gatewayForbiddenDevice } from '../gateways/gateway-auth';
import { gatewayOnlyViolation } from '../devices/device-auth.guard';
import { DeviceCommandsService } from '../devices/device-commands.service';
import { loraConfirmedCadenceSec, loraNextInterval, testCommandTtlSec, transportIntervals } from '../devices/intervals';

export type ZoneName = 'GREEN' | 'YELLOW' | 'ORANGE' | 'RED' | 'ESCAPE' | 'UNKNOWN';

/** A stored pulse older than this is not shown as the current one. */
/** The live position time may exceed the receive time by this much at most (a collar clock slightly ahead). */
export const LIVE_TIME_FUTURE_TOLERANCE_MS = 5_000;
export const STORED_HEART_RATE_MAX_AGE_MS = 120_000;
/** The device row (status, heartbeat, signal) is rewritten at most this often unless the status changes. */
export const DEVICE_WRITE_MIN_MS = 10_000;
/** While an animal stays outside / has an unreliable fix, the alert is re-checked at most this often. */
export const ALERT_RECHECK_MS = 15_000;
/** Interval of the SSE keepalive event. */
const KEEPALIVE_MS = 15_000;
/** How often an open stream re-checks that its token was not revoked (logout-all / password change). */
const REVOCATION_CHECK_MS = 30_000;

/**
 * Per-device state of the last pings, in process memory (single instance). The telemetry table has no
 * zone column, so "the zone changed" can only be known from here; after a restart the first ping of a
 * device simply counts as a change and is stored.
 */
interface DeviceTrack {
  seenAt: number;
  /** Zone of the last processed ping that had a fix. */
  zone: ZoneName | null;
  /** The last ping with a fix was unreliable (a GPS_LOST alert may be open). */
  lowAccuracy: boolean;
  /**
   * A GPS_LOST alert may still be open: set by an unreliable fix, cleared only once a reliable fix has
   * actually run resolveGpsLost (whatever its zone, also UNKNOWN / NO_BOUNDARY). Unknown after a restart.
   */
  gpsLostMaybeOpen: boolean;
  /** The last ping carried a pulse. */
  hadHeartRate: boolean;
  /** Server time (ms) the last Telemetry row was stored. */
  storedAt: number;
  /** Server time (ms) the breach / GPS_LOST alert was last looked at. */
  alertCheckedAt: number;
}

export interface TelemetryStreamEvent {
  /** Farm of the device; unclaimed devices (null) are never streamed. */
  farmId: string | null;
  deviceId: string;
  code: string | null;
  animalId: string | null;
  animalName?: string | null;
  heartRate: number | null;
  lastHeartRateAt: string | null;
  pulseThreat: PulseThreatDto | null;
  latitude: number | null;
  longitude: number | null;
  accuracyM: number | null;
  zone: ZoneName;
  inFence: boolean | null;
  distanceToBorderMeters: number | null;
  sound: boolean;
  vibrate: boolean;
  /** Time of the last contact with the collar (the ping time). NOT the time of the position: see `positionAt`. */
  lastSeenAt: string;
  /**
   * Additive. Time of the position this event carries: the ping time of a fix that became the animal's newest position, the time of
   * the operator's move for a GPS_MANUAL point. null = the event carries NO new position (a pulse-only ping, a low-accuracy packet that
   * repeats the last known point, a GPS_MANUAL collar without a point); absent = an older server (clients then order by lastSeenAt).
   */
  positionAt?: string | null;
  serverTime: string;
  rssi: number | null;
  /** Control mode of the collar (AUTO when unknown). */
  controlMode: CollarControlMode;
  /** MANUAL = the position is the operator's dragged point (GPS_MANUAL), GPS = the collar's own fix. */
  positionSource: PositionSource;
}

/** Severity of a zone for signalling: entering a higher rank is an escalation. */
export function zoneRank(zone: ZoneName | null | undefined): number {
  switch (zone) {
    case 'YELLOW':
      return 1;
    case 'ORANGE':
      return 2;
    case 'RED':
      return 3;
    default:
      return 0; // GREEN, ESCAPE (silent), UNKNOWN, none
  }
}

/**
 * Escalation state of an animal (in process memory): the highest signalling rank reached in the current
 * episode. A new episode starts only after the animal was in GREEN continuously for ESCALATION_RESET_SEC;
 * a single GREEN ping or an UNKNOWN / unreliable ping never resets it, so GPS noise on a zone line cannot
 * re-fire an escalation (which bypasses the cooldown).
 */
interface Episode {
  /** Cellular / LoRa: highest rank reached in the episode (rearmed only after a confirmed continuous GREEN). */
  rank: number;
  greenSince: number | null;
  /** Time of the last GREEN sample of the current green stretch. */
  greenLastAt: number;
  seenAt: number;
  /** Wi-Fi / legacy repeat rule: when a cue of each LEVEL (zone) was last issued to this animal. A level may cue again once its own window has passed. */
  lastCueByZone: Partial<Record<'YELLOW' | 'ORANGE' | 'RED', number>>;
  /** The most recent cue issued (any level), its zone rank, and how many cueRetry cues were issued since the last ordinary one. */
  lastCueAt: number | null;
  lastCueRank: number;
  retries: number;
}
interface FarmCollar {
  arrivals: number[];
  shortUntil: number;
  issuedSec: number;
}
export const DEFAULT_ESCALATION_RESET_SEC = 60;
/** A collar counts as "near the border" for the shared-IP budget this long after its last near-border ping. */
export const NEAR_BORDER_WINDOW_MS = 120_000;
/** Farm budget in requests per minute behind one IP (the per-IP limit is 300): 160 for ordinary traffic, the other 40 are the priority share (breach-related events). */
export const DEFAULT_NEAR_BORDER_BUDGET_PER_MIN = 160;
const DEFAULT_PRIORITY_BUDGET_PER_MIN = 40;
/** A cueRetry is believed only when a cue was issued to the animal at most this long ago, and at most this many times in a row (see the retry block). */
const CUE_RETRY_WINDOW_MS = 30_000;
const CUE_RETRY_MAX = 6;
/** Zone lines of GeofenceService.evaluateLocation (metres): inside 20 and 5 from the border; outside 100 (ESCAPE); ESCAPE speed in km/h. */
const CUE_ESCAPE_KMH = 15;
/** Wi-Fi / legacy: a signal of the same animal and kind is repeated no sooner than the cadence the zone had before the 5 s cadence (old behaviour). */
export const DEFAULT_WIFI_SIGNAL_REPEAT_RED_SEC = 60;
export const DEFAULT_WIFI_SIGNAL_REPEAT_YELLOW_ORANGE_SEC = 300;

/** A command is re-delivered (same id) until delivered this many times ... */
export const COMMAND_MAX_DELIVERIES = 2;
/** ... or until this long after the first delivery. */
export const COMMAND_REDELIVER_WINDOW_MS = 20_000;

/** A backfill (queued) sample may be this old (hardware-v1). */
export const BACKFILL_MAX_AGE_SEC = 86_400;
export { BATTERY_MV_MIN, BATTERY_MV_MAX, isValidBatteryMv } from './battery-range';
import { isVoltageFieldEnabled } from './battery-range';
import { PROTECTION_REFRESH_MS, protectionWindowMs } from '../devices/protection';
/**
 * (deviceId, bootId, seq) is unique FOR EVER: the protocol forbids a seq wrap within one boot (seq 0xFFFF is the last
 * packet of a boot, the next one needs a new bootId), so a repeated key is always a duplicate, however old the first copy.
 */

/**
 * A (deviceId, bootId, seq) row that was claimed but never completed (processedAt = null) is taken over by the next copy of the
 * packet once its claim is this old; a younger one means "the first copy is still being processed": 503 + Retry-After.
 */
export const SEQ_CLAIM_TTL_MS = 30_000;

/**
 * protectionWeak (collar cannot track the fence closely): a PROTECTION_WEAK alert needs the state to have held this long, seen in LIVE
 * packets ...
 */
export const PROTECTION_WEAK_HOLD_MS = 30 * 60_000;
// ... without a silence longer than protectionWindowMs(device) between two live packets that both said weak (a longer gap starts a new run).

/** Request fields introduced by hardware-v1: any of them (or a gateway key) switches on the extended response. */
const EXTENDED_FIELDS = [
  'transport', 'rssi', 'snr', 'seq', 'bootId', 'ageSec', 'backfill', 'batteryMv', 'activity', 'motionState',
  'temperatureC', 'cfgVersion', 'autonomous', 'events', 'ackCmd', 'ackCmdStatus', 'ackCfg', 'ackCfgStatus', 'timeValid',
  'protectionWeak', 'signalled',
] as const;

const isUniqueViolation = (e: any) => e?.code === 'P2002';

@Injectable()
export class TelemetryService {
  private readonly logger = new Logger(TelemetryService.name);
  private readonly telemetryEvents$ = new Subject<TelemetryStreamEvent>();
  private readonly track = new Map<string, DeviceTrack>();
  private readonly episodes = new Map<string, Episode>();
  /** Real traffic of the Wi-Fi / legacy collars of each farm (arrivals in the last minute), for the shared-IP budget, see farmPacing. */
  private readonly farmLoad = new Map<string, Map<string, FarmCollar>>();
  private trackCalls = 0;
  /**
   * Devices whose breach / return / GPS_LOST alert logic may not have completed (an alert call threw after the animal row had
   * been moved). The next ping of the device re-runs it even though the stored flag already shows the new state.
   */
  private readonly alertPending = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly geofenceService: GeofenceService,
    private readonly alertsService: AlertsService,
    private readonly configService: ConfigService,
    private readonly signals: SignalsService,
    private readonly live: LiveViewersService = new LiveViewersService(),
    private readonly collarConfig: CollarConfigService = new CollarConfigService(prisma, configService),
    private readonly commands: DeviceCommandsService = new DeviceCommandsService(prisma),
  ) {}

  private get rejections(): ConfigRejectionService {
    return new ConfigRejectionService(this.prisma, this.alertsService);
  }

  /**
   * Stream of real-time telemetry events of ONE farm (unclaimed devices are never included).
   * Can be further filtered by device code/id or animal id.
   */
  getTelemetryStream(farmId: string, code?: string, animalId?: string): Observable<TelemetryStreamEvent> {
    return this.telemetryEvents$.asObservable().pipe(
      filter((ev) => {
        if (!farmId || ev.farmId !== farmId) return false;
        if (code && ev.code !== code && ev.deviceId !== code) return false;
        if (animalId && ev.animalId !== animalId) return false;
        return true;
      }),
    );
  }

  /**
   * The SSE stream of a farm for the web client. Counts as a live viewer of the farm (collars of a live
   * farm are told to ping often, see nextInterval) until the client disconnects. Throws 429 when the user
   * already holds the maximum of open streams. Emits a keepalive immediately and every 15 s. The stream is
   * ended (completed) when the JWT expires (`expiresAtSec`) and on the first keepalive tick after the user
   * stopped being a member of the farm; the viewer and the stream slot are released either way.
   */
  openStream(args: {
    userId: string;
    farmId: string;
    code?: string;
    animalId?: string;
    /** JWT `exp` (seconds since epoch). */
    expiresAtSec?: number;
    /** JWT `iat` (seconds); enables the revocation re-check. */
    issuedAtSec?: number;
  }): Observable<MessageEvent> {
    const { userId, farmId } = args;
    if (this.live.userStreams(userId) >= MAX_STREAMS_PER_USER) throw tooManyStreams();
    const keepalive = (): MessageEvent => ({ data: { type: 'keepalive', serverTime: new Date().toISOString() } });
    return new Observable<MessageEvent>((subscriber) => {
      const releaseUser = this.live.acquireUser(userId, MAX_STREAMS_PER_USER);
      if (!releaseUser) {
        subscriber.error(tooManyStreams());
        return undefined;
      }
      const releaseFarm = this.live.join(farmId);
      const subs = new Subscription();
      subscriber.next(keepalive());
      subs.add(
        this.getTelemetryStream(farmId, args.code, args.animalId)
          .pipe(map(({ farmId: _farmId, ...ev }): MessageEvent => ({ data: { type: 'telemetry', ...ev } })))
          .subscribe({ next: (m) => subscriber.next(m), error: (e) => subscriber.error(e) }),
      );
      subs.add(
        interval(KEEPALIVE_MS)
          .pipe(concatMap(() => this.stillMember(userId, farmId)))
          .subscribe((member) => {
            if (member) subscriber.next(keepalive());
            else subscriber.complete();
          }),
      );
      if (typeof args.issuedAtSec === 'number') {
        const iat = args.issuedAtSec;
        subs.add(
          interval(REVOCATION_CHECK_MS)
            .pipe(concatMap(() => this.tokenRevoked(userId, iat)))
            .subscribe((revoked) => {
              if (revoked) subscriber.complete();
            }),
        );
      }
      let expiryTimer: NodeJS.Timeout | undefined;
      if (typeof args.expiresAtSec === 'number') {
        const ms = Math.min(Math.max(args.expiresAtSec * 1000 - Date.now(), 0), 2 ** 31 - 1);
        expiryTimer = setTimeout(() => subscriber.complete(), ms);
        expiryTimer.unref?.();
      }
      return () => {
        subs.unsubscribe();
        if (expiryTimer) clearTimeout(expiryTimer);
        releaseFarm();
        releaseUser();
      };
    });
  }

  /** Same rule as JwtStrategy: a token with iat <= floor(passwordChangedAt) (or a deleted user) is revoked. DB errors keep the stream. */
  private async tokenRevoked(userId: string, iatSec: number): Promise<boolean> {
    try {
      const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { passwordChangedAt: true } });
      if (!u) return true;
      return !!u.passwordChangedAt && iatSec <= Math.floor(u.passwordChangedAt.getTime() / 1000);
    } catch (e) {
      this.logger.warn(`stream token check failed: ${(e as Error).message}`);
      return false;
    }
  }

  /** Membership re-check of an open stream. A database error does not end the stream. */
  private async stillMember(userId: string, farmId: string): Promise<boolean> {
    try {
      const m = await this.prisma.farmMember.findUnique({
        where: { userId_farmId: { userId, farmId } },
        select: { farmId: true },
      });
      return !!m;
    } catch (e) {
      this.logger.warn(`stream membership check failed: ${(e as Error).message}`);
      return true;
    }
  }

  /** Broadcasts an event to the open streams of its farm (also used by the manual-position route). */
  publishEvent(ev: TelemetryStreamEvent) {
    try {
      this.telemetryEvents$.next(ev);
    } catch (e) {
      this.logger.warn(`Failed to broadcast telemetry event: ${(e as Error).message}`);
    }
  }

  /** The stored pulse of an animal while it is still fresh (<= 120 s), else null. */
  static freshStoredHeartRate(animal: any, nowMs: number): { value: number; at: string } | null {
    if (animal?.lastHeartRate != null && animal.lastHeartRateAt) {
      const at = new Date(animal.lastHeartRateAt).getTime();
      if (nowMs - at <= STORED_HEART_RATE_MAX_AGE_MS) return { value: animal.lastHeartRate, at: new Date(at).toISOString() };
    }
    return null;
  }

  private num(key: string, def: number): number {
    const n = parseInt(this.configService.get<string>(key, String(def)), 10);
    return Number.isInteger(n) && n > 0 ? n : def;
  }

  /** Like num, but 0 is a valid value. */
  private numNonNeg(key: string, def: number): number {
    const raw = this.configService.get<string>(key, String(def));
    const n = Number(raw);
    return raw !== '' && raw != null && Number.isInteger(n) && n >= 0 ? n : def;
  }

  /**
   * Updates the episode of the animal with a fresh ping of a KNOWN zone and says whether the zone is a
   * escalation: a rank higher than any reached in the episode. The first ping of an animal (also after a
   * restart) only opens the episode: the normal cooldown applies.
   */
  private episodeEscalation(animalId: string, zone: ZoneName, nowMs: number, resetMs: number): boolean {
    const rank = zoneRank(zone);
    let ep = this.episodes.get(animalId);
    if (!ep) {
      ep = { rank, greenSince: zone === 'GREEN' ? nowMs : null, greenLastAt: nowMs, seenAt: nowMs, lastCueByZone: {}, lastCueAt: null, lastCueRank: 0, retries: 0 };
      this.episodes.set(animalId, ep);
      return false;
    }
    ep.seenAt = nowMs;
    if (zone === 'GREEN') {
      if (ep.greenSince === null) ep.greenSince = nowMs;
      ep.greenLastAt = nowMs;
      if (nowMs - ep.greenSince >= resetMs) ep.rank = 0;
    } else {
      ep.greenSince = null; // any other known zone interrupts the green stretch
    }
    const escalated = rank > ep.rank;
    if (escalated) ep.rank = rank;
    return escalated;
  }

  /** An unreliable (UNKNOWN) accepted sample: interrupts the green stretch, never resets the episode's maximum rank. */
  private episodeInterrupt(animalId: string, nowMs: number) {
    const ep = this.episodes.get(animalId);
    if (!ep) return;
    ep.greenSince = null; ep.seenAt = nowMs;
  }

  /**
   * Wi-Fi / legacy repeat rule, per LEVEL: a cue of a zone (YELLOW, ORANGE, RED) is allowed when the last cue of THAT zone is older than its
   * window (RED 60 s, YELLOW and ORANGE 300 s). Nothing else matters: not how long the animal has been in the zone, not what happened in between.
   * So a second approach to the fence cues at once as soon as the level has been quiet for its window, and a standing animal gets at most one
   * cue per window per level (the ceiling).
   */
  private repeatAllowed(animalId: string, zone: ZoneName, nowMs: number): boolean {
    const repeatSec = this.wifiRepeatSec(zone);
    if (repeatSec <= 0) return true;                           // 0 = only SIGNAL_COOLDOWN_SEC (the old behaviour)
    const last = this.episodes.get(animalId)?.lastCueByZone[zone as 'YELLOW' | 'ORANGE' | 'RED'];
    return last === undefined || nowMs - last >= repeatSec * 1000;
  }

  /** A cue of a heavier zone than the animal's previous cue (ORANGE -> RED, YELLOW -> ORANGE): delivered inside the per-kind cooldown. */
  private heavierThanLastCue(animalId: string, zone: ZoneName): boolean {
    const ep = this.episodes.get(animalId);
    return !!ep && zoneRank(zone) > ep.lastCueRank;
  }

  private noteCue(animalId: string, zone: ZoneName, nowMs: number) {
    const ep = this.episodes.get(animalId);
    if (!ep) return;
    ep.lastCueByZone[zone as 'YELLOW' | 'ORANGE' | 'RED'] = nowMs;
    ep.lastCueAt = nowMs;
    ep.lastCueRank = zoneRank(zone);
    ep.retries = 0;
  }

  /**
   * Farm pacing for Wi-Fi / legacy collars. A farm behind ONE public IP shares the per-IP limit (300 / min). Every collar that really sends at a
   * short cadence is counted from its OBSERVED arrivals (not from the interval it was told: a GREEN collar on its own protective timer, a live
   * viewer, events), so the budget governs real traffic. With n short-cadence collars and the budget B left after the ordinary ones, the short
   * cadence is stretched to max(floor, ceil(n * 60 / B)), B = WIFI_NEAR_BORDER_BUDGET_PER_MIN (160: the other 40 of the 200 per minute are the
   * priority share of the collars' own breach-related events, which are not paced). `wantsShort` = this collar is near the border, watched live
   * or already sending fast. Returns the stretched seconds and whether this collar is a short-cadence one.
   */
  private farmPacing(farmId: string | null | undefined, deviceId: string, wantsShort: boolean, issuedSec: number, nowMs: number): { sec: number; short: boolean; prioritySec: number } {
    const floorSec = 1;
    if (!farmId) return { sec: floorSec, short: false, prioritySec: floorSec };
    const farm = this.farmLoad.get(farmId);
    if (!farm) return { sec: floorSec, short: false, prioritySec: floorSec };
    const rateOf = (rec: FarmCollar) => rec.arrivals.filter((t) => nowMs - t <= 60_000).length;
    const me = farm.get(deviceId);
    const observedShort = !!me && rateOf(me) >= 2;
    const short = wantsShort || observedShort;
    if (me) { me.shortUntil = short ? nowMs + NEAR_BORDER_WINDOW_MS : me.shortUntil; me.issuedSec = issuedSec; }
    if (!short) return { sec: floorSec, short: false, prioritySec: floorSec };
    let nShort = 1;
    let ordinary = 0;
    for (const [d, rec] of farm) {
      if (d === deviceId) continue;
      const rate = rateOf(rec);
      if (rate >= 2 || rec.shortUntil > nowMs) nShort++;
      else ordinary += rate;
    }
    const budget = this.num('WIFI_NEAR_BORDER_BUDGET_PER_MIN', DEFAULT_NEAR_BORDER_BUDGET_PER_MIN);
    const available = Math.max(budget - ordinary, Math.ceil(budget / 8));
    // The priority share (the rest of the 200 per minute): how often ONE collar may send a breach-related event ahead of its paced send.
    const prioBudget = Math.max(1, this.num('WIFI_PRIORITY_BUDGET_PER_MIN', DEFAULT_PRIORITY_BUDGET_PER_MIN));
    return { sec: Math.min(300, Math.max(floorSec, Math.ceil((nShort * 60) / available))), short: true, prioritySec: Math.min(3600, Math.max(2, Math.ceil((nShort * 60) / prioBudget))) };
  }

  private noteArrival(farmId: string | null | undefined, deviceId: string, nowMs: number) {
    if (!farmId) return;
    let farm = this.farmLoad.get(farmId);
    if (!farm) { farm = new Map(); this.farmLoad.set(farmId, farm); }
    let rec = farm.get(deviceId);
    if (!rec) { rec = { arrivals: [], shortUntil: 0, issuedSec: 0 }; farm.set(deviceId, rec); }
    rec.arrivals.push(nowMs);
    while (rec.arrivals.length && nowMs - rec.arrivals[0] > 60_000) rec.arrivals.shift();
    if (rec.arrivals.length > 400) rec.arrivals.splice(0, rec.arrivals.length - 400);
  }

  /**
   * How far (metres, any direction) the animal may move from the SUBMITTED position before the cue policy would change: the distance to the nearest
   * zone line (the fence itself, the 5 m and 20 m lines inside, the 100 m ESCAPE line outside). The distance to the border is 1-Lipschitz in the
   * position, so this bound holds for any polygon. The collar has no polygon and uses this to decide whether a delayed reply may still actuate.
   */
  private cueSlackM(zone: ZoneName, d: number | null): number | undefined {
    if (d === null || !(zone === 'YELLOW' || zone === 'ORANGE' || zone === 'RED')) return undefined;
    const lines = zone === 'RED' ? [d, 100 - d] : [d, Math.abs(d - 5), Math.abs(d - 20)];
    const m = Math.min(...lines.filter((x) => x >= 0));
    return Math.max(0, Math.round((m - 0.1) * 10) / 10);   // d is rounded to 0.1 m
  }

  private wifiRepeatSec(zone: ZoneName): number {
    if (zone === 'RED') return this.numNonNeg('WIFI_SIGNAL_REPEAT_RED_SEC', DEFAULT_WIFI_SIGNAL_REPEAT_RED_SEC);
    if (zone === 'YELLOW' || zone === 'ORANGE') return this.numNonNeg('WIFI_SIGNAL_REPEAT_YELLOW_ORANGE_SEC', DEFAULT_WIFI_SIGNAL_REPEAT_YELLOW_ORANGE_SEC);
    return 0;
  }

  private pruneTrack(nowMs: number) {
    if (++this.trackCalls % 500 !== 0 && this.track.size < 5000) return;
    for (const [k, v] of this.track) if (nowMs - v.seenAt > 3600_000) this.track.delete(k);
    for (const [k, v] of this.episodes) if (nowMs - v.seenAt > 3600_000) this.episodes.delete(k);
    for (const [farm, devs] of this.farmLoad) {
      for (const [d, rec] of devs) if (!rec.arrivals.length || nowMs - rec.arrivals[rec.arrivals.length - 1] > 300_000) devs.delete(d);
      if (devs.size === 0) this.farmLoad.delete(farm);
    }
  }

  /**
   * Handles a ping from an already authenticated device (see DeviceAuthGuard).
   * Devices are never created here.
   *
   * Fail-closed: without a usable boundary, or with an unreliable fix, the zone is UNKNOWN,
   * every actuator is off and the position is still stored. The impulse is never produced.
   */
  async processDeviceTelemetry(
    device: any,
    dto: DeviceTelemetryDto,
    ctx: { gateway?: GatewayPrincipal | null } = {},
  ): Promise<DeviceTelemetryResponseDto> {
    const handle: { claimedId: string | null } = { claimedId: null };
    try {
      return await this.process(device, dto, ctx, handle);
    } catch (e) {
      // Whatever threw after the (bootId, seq) key was claimed: free the claim AT ONCE, so that the base's retry is taken as
      // the same packet to be processed again (not as a finished duplicate). Every side effect below is safe to re-run.
      if (handle.claimedId) await this.releaseClaim(handle.claimedId);
      throw e;
    }
  }

  private async process(
    device: any,
    dto: DeviceTelemetryDto,
    ctx: { gateway?: GatewayPrincipal | null },
    handle: { claimedId: string | null },
  ): Promise<DeviceTelemetryResponseDto> {
    if (!device || device.deviceId !== dto.deviceId) {
      throw new UnauthorizedException(DEVICE_AUTH_ERROR);
    }

    // ---- hardware-v1: new optional fields (a legacy ping skips all of this) ----
    const gateway = ctx.gateway ?? null;
    const extended = !!gateway || EXTENDED_FIELDS.some((f) => (dto as any)[f] !== undefined);
    if (extended) {
      if (gateway && device.farmId !== gateway.farmId) throw gatewayForbiddenDevice();
      if (!gateway) {
        const v = gatewayOnlyViolation(dto);
        if (v) throw new BadRequestException(v);
      }
      // batteryMv stays "an unknown field" until the owner enables COLLAR_BATTERY_ENABLED.
      if (dto.batteryMv !== undefined && !isVoltageFieldEnabled(this.configService.get<string>('COLLAR_BATTERY_ENABLED', 'false'))) {
        throw new BadRequestException('property batteryMv should not exist');
      }
    }
    // lora-safety: "applied" CONFIG_ACK for version V (ackCfgStatus 0) is the report that the collar runs V; a packet that did not send
    // cfgVersion as well is read as cfgVersion = V (same confirmation rules, same CONFIG_STALE closing). A refusal never sets it.
    if (gateway && dto.ackCfgStatus === 0 && dto.ackCfg !== undefined && dto.cfgVersion === undefined) dto.cfgVersion = dto.ackCfg;
    const transport: 'WIFI' | 'LORA' | 'CELL' = dto.transport ?? (gateway ? 'LORA' : 'WIFI');
    const backfill = dto.backfill === true;
    // The collar's clock was not valid when the sample was taken (gateway only; absent = true): the sample is HISTORY stored at the time
    // the base received it minus ageSec, never a fresh position (no move, no zone signals or alerts, no broadcast). Everything else the
    // packet carries (link data, (bootId, seq) claim, acks, cfgVersion, events) is handled exactly as for any packet of its `backfill` kind.
    const timeUnknown = !!gateway && dto.timeValid === false;
    const hasSeq = !!gateway && dto.seq !== undefined && dto.bootId !== undefined;
    // A LoRa packet always carries the collar's (bootId, seq) (lora-protocol.md): without them it cannot be deduplicated, so a
    // retransmission would be counted again. Rejected before anything is written.
    if (gateway && transport === 'LORA' && !hasSeq) {
      throw new BadRequestException('seq and bootId are required for transport LORA');
    }

    // Anti-replay and timestamp window
    const hasFix = typeof dto.latitude === 'number' && typeof dto.longitude === 'number';
    const lat = dto.latitude as number;
    const lng = dto.longitude as number;
    const acc = dto.accuracy as number;
    // A pulse-only ping (no GPS fix, e.g. indoors) may omit the timestamp: server time is used.
    const now0 = new Date();
    // Time of the sample: `timestamp` wins, then receivedAt - ageSec (LoRa), else the server time.
    let pingTime = timeUnknown
      ? new Date(now0.getTime() - (dto.ageSec ?? 0) * 1000)
      : dto.timestamp
      ? new Date(dto.timestamp)
      : dto.ageSec !== undefined
        ? new Date(now0.getTime() - dto.ageSec * 1000)
        : now0;
    const now = new Date();
    const nowMs = now.getTime();
    const maxAgeMs = Math.max(this.num('TELEMETRY_MAX_AGE_SEC', 600), backfill ? BACKFILL_MAX_AGE_SEC : 0) * 1000;
    const maxFutureMs = this.num('TELEMETRY_MAX_FUTURE_SEC', 120) * 1000;
    const skew = pingTime.getTime() - nowMs; // negative = in the past
    if (Number.isNaN(skew) || skew < -maxAgeMs || skew > maxFutureMs) {
      throw new BadRequestException('Telemetry timestamp is invalid or outside the acceptable time window.');
    }

    // The LIVE position time never runs ahead of the receive time by more than a small tolerance: a collar whose clock is a minute fast would
    // otherwise push the animal's lastSeenAt into the future and make every correct position after its clock recovers "stale" for that long.
    // The original `timestamp` stays in the history row.
    const liveAt = pingTime.getTime() > nowMs + LIVE_TIME_FUTURE_TOLERANCE_MS ? new Date(nowMs + LIVE_TIME_FUTURE_TOLERANCE_MS) : pingTime;
    const st = this.track.get(device.deviceId);
    this.pruneTrack(nowMs);

    const animal = device.animal;
    // A MANUAL / GPS_MANUAL mode without operator activity for CONTROL_MODE_TTL_MIN lapses to AUTO (lazily
    // here; the background watcher does the same for silent collars).
    if (
      animal &&
      !device.isSimulated &&
      (device.controlMode === 'GPS_MANUAL' || device.controlMode === 'MANUAL') &&
      isControlModeExpired(device, nowMs, this.num('CONTROL_MODE_TTL_MIN', 120) * 60_000)
    ) {
      await this.prisma.device.update({ where: { id: device.id }, data: AUTO_RESET_DATA });
      if (device.controlMode === 'GPS_MANUAL') {
        // The animal still carries the dragged point: restore the last real fix so this ping is not stale.
        animal.lastSeenAt = await leaveGpsManual(this.prisma, device.deviceId, animal.id);
      }
      Object.assign(device, { ...AUTO_RESET_DATA });
    }
    // The control mode applies to real collars attached to an animal; anything else behaves as AUTO.
    const controlMode: CollarControlMode =
      animal && !device.isSimulated && (device.controlMode === 'GPS_MANUAL' || device.controlMode === 'MANUAL')
        ? device.controlMode
        : 'AUTO';
    const manualGps = controlMode === 'GPS_MANUAL';
    const manualLat: number | null = typeof device.manualLatitude === 'number' ? device.manualLatitude : null;
    const manualLng: number | null = typeof device.manualLongitude === 'number' ? device.manualLongitude : null;
    const hasManual = manualGps && manualLat !== null && manualLng !== null;
    // The position the zone logic works with: the collar's fix, or in GPS_MANUAL the operator's point
    // (accuracy 0, speed 0). The real GPS of a GPS_MANUAL collar is only stored in the telemetry row.
    const evalFix = timeUnknown ? false : manualGps ? hasManual : hasFix;
    const eLat = manualGps ? (manualLat as number) : lat;
    const eLng = manualGps ? (manualLng as number) : lng;
    const eAcc = manualGps ? 0 : acc;
    const eSpeed = manualGps ? 0 : dto.speedKmh;

    // A retried ping (same device + timestamp) is answered but not counted again.
    // A packet with (bootId, seq) is deduplicated by that key below (a database unique constraint), not by time.
    let duplicate = hasSeq
      ? false
      : !!(await this.prisma.telemetry.findFirst({
          where: { deviceId: device.deviceId, timestamp: pingTime },
          select: { id: true },
        }));
    // An older or equal timestamp must not move the animal backwards.
    // (A re-run of a taken-over claim accepts an equal time: the first run may already have moved the animal to this sample.)
    const isStale = (rerunning: boolean) => {
      if (manualGps || !hasFix || !animal?.lastSeenAt) return false;
      const seen = new Date(animal.lastSeenAt).getTime();
      return rerunning ? pingTime.getTime() < seen : pingTime.getTime() <= seen;
    };
    let stale = isStale(false);
    // A queued (backfill) sample is history: no signals, no device status, alerts carry the event time.
    const historical = backfill;
    let seqDuplicate = false;
    // This sample became the animal's newest position (the forward-only update took it).
    let positionMoved = false;

    let prevOutside: boolean = device.animal?.isOutsideGeofence ?? false;
    let isOutside: boolean = prevOutside;
    // The packet is being processed again after a failed / abandoned first run (taken-over claim).
    let rerun = false;
    // Reference time of the packet's `events` and `ageSec`: the first receipt, so that a re-run computes the same instants.
    let receivedAt: Date = now0;
    let zone: ZoneName = 'UNKNOWN';
    let inFence: boolean | null = null;
    let distanceToBorderMeters: number | null = null;
    let toneFrequencyHz = 0;
    let sound = false;
    let vibrate = false;
    let unknownReason: string | null = evalFix ? 'NO_BOUNDARY' : manualGps ? 'NO_MANUAL_POSITION' : 'NO_FIX';
    let suppressedBy: 'SIGNAL_LIMIT' | null = null;
    let lowAccuracy = false;
    let gpsLostMaybeOpen = st ? st.gpsLostMaybeOpen : true;
    let alertCheckedAt = st?.alertCheckedAt ?? 0;
    let outside = false; // outside on a fresh (non-stale) ping: emergency cadence

    const claimed = !!device.farmId;
    const normalInterval = this.num('NORMAL_PING_INTERVAL_SEC', 300);
    const emergencyInterval = this.num('EMERGENCY_PING_INTERVAL_SEC', 60);
    const liveInterval = Math.min(Math.max(this.num('LIVE_PING_INTERVAL_SEC', 1), 1), 60);
    const unclaimedInterval = this.num('UNCLAIMED_PING_INTERVAL_SEC', 30);
    const lingerSec = this.numNonNeg('LIVE_LINGER_SEC', 120);
    const storeMinMs = this.numNonNeg('TELEMETRY_STORE_MIN_SEC', 10) * 1000;
    const cooldownSec = this.numNonNeg('SIGNAL_COOLDOWN_SEC', DEFAULT_SIGNAL_COOLDOWN_SEC);

    const rawHr: number | null = typeof dto.heartRate === 'number' ? dto.heartRate : null;
    const hr: number | null = rawHr !== null ? smoothHeartRate(device.animal?.lastHeartRate, rawHr) : null;
    const polygon = animal?.activeGeofence?.polygonJson ?? null;

    // What the new fields add to the stored row (empty for a legacy ping, so its row is unchanged).
    const extras: Record<string, unknown> = {};
    if (extended) {
      const put = (k: string, v: unknown) => { if (v !== undefined) extras[k] = v; };
      put('transport', transport);
      if (gateway) put('gatewayId', gateway.id);
      put('rssi', dto.rssi); put('snr', dto.snr); put('seq', dto.seq);
      put('bootId', dto.bootId !== undefined ? BigInt(dto.bootId) : undefined);
      put('batteryMv', dto.batteryMv); put('activity', dto.activity); put('motionState', dto.motionState);
      put('temperatureC', dto.temperatureC); put('ageSec', dto.ageSec); put('backfill', dto.backfill);
      put('autonomous', dto.autonomous);
      put('protectionWeak', dto.protectionWeak); put('signalled', dto.signalled);
      put('cfgVersion', dto.cfgVersion !== undefined ? BigInt(dto.cfgVersion) : undefined);
      if (dto.events?.length) {
        put('events', dto.events.map((e) => ({ ...e, ageSec: undefined, at: new Date(now0.getTime() - e.ageSec * 1000).toISOString() })));
      }
    }

    // Origin of the stored position (migration 0023): the same fields on both write paths. Not a position (no fix) = not a point.
    const provenanceSource: PointSource = device.isSimulated || animal?.isDemo ? 'DEMO' : manualGps ? 'MANUAL' : 'GPS';
    const timeReliable = !timeUnknown && (dto.timestamp !== undefined || dto.ageSec !== undefined);
    const provenance = async (): Promise<Record<string, unknown>> => {
      if (!hasFix) return {};
      const prev: any = await this.prisma.telemetry.findFirst({
        // The nearest point NOT AFTER this one (equal time included: decideProvenance gives an equal time a segment of its own).
        // Served by the index (deviceId, timestamp DESC) of telemetry: one index probe, rows without coordinates are skipped in it.
        where: { deviceId: device.deviceId, latitude: { not: null }, timestamp: { lte: pingTime } },
        orderBy: { timestamp: 'desc' },
        select: { timestamp: true, pointSource: true, timeReliable: true, segmentId: true },
      });
      return { ...decideProvenance({ source: provenanceSource, timeReliable, backfill, at: pingTime, prev: prev ? { ...prev, timestamp: new Date(prev.timestamp) } : null, newId: randomUUID }) };
    };

    // Claim (deviceId, bootId, seq) BEFORE any side effect: the unique index decides which of two concurrent
    // copies of a packet is the first; the other one gets the quiet duplicate treatment.
    let claimedRowId: string | null = null;
    if (hasSeq) {
      const claim = await this.claimSeq(
        {
          deviceId: device.deviceId, animalId: animal?.id,
          latitude: hasFix ? lat : null, longitude: hasFix ? lng : null, accuracy: hasFix ? acc : null,
          signal: dto.signal, heartRate: hr, satellites: dto.satellites ?? null,
          // Until the packet is completed this is the PRE-state of the animal (a re-run needs it); completion writes the zone result.
          isOutsideGeofence: device.animal?.isOutsideGeofence ?? false, timestamp: pingTime, ...extras, ...(await provenance()),
        },
        now0,
      );
      if (claim.duplicate) {
        seqDuplicate = true;
        duplicate = true;
        stale = true;
      } else {
        claimedRowId = claim.id;
        handle.claimedId = claim.id;
        if (claim.takeover) {
          // The first run died or threw halfway: do all of it again with the first run's inputs.
          rerun = true;
          pingTime = claim.takeover.timestamp;
          receivedAt = claim.takeover.receivedAt;
          prevOutside = claim.takeover.prevOutside;
          isOutside = prevOutside;
          stale = isStale(true);
        }
      }
    }
    const touchDevice = !historical && !seqDuplicate;

    // hardware-v1: signals the collar delivered on its own (events) go to the history at their real time, once per
    // packet: only the packet that won the (bootId, seq) claim gets here. ZONE events stay in Telemetry.events (the
    // server's own zone, from the position, decides alerts).
    if (extended && gateway && hasSeq && !seqDuplicate && animal && device.farmId && dto.events?.length) {
      const delivered = dto.events
        .filter((e) => e.type === 'SIGNAL' && (e.level === 'SOUND' || e.level === 'VIBRATION'))
        .map((e) => ({ level: e.level as 'SOUND' | 'VIBRATION', at: new Date(receivedAt.getTime() - e.ageSec * 1000) }));
      if (delivered.length) {
        await this.signals.recordDelivered({
          farmId: device.farmId,
          timezone: device.farm?.timezone ?? 'Asia/Aqtau',
          animal: { id: animal.id, name: animal.name, isDemo: !!animal.isDemo },
          deviceId: device.deviceId,
          events: delivered,
        });
      }
    }

    // The "unsure" case: nothing proves that the alert logic of the animal's last move ran to the end (a taken-over claim, an alert
    // call that threw, a process that has just started), so a breach is re-checked and a return re-resolved whatever the stored flag says.
    const unsure = rerun || !st || this.alertPending.has(device.deviceId);

    if (animal && evalFix) {
      const evaluation = this.geofenceService.evaluateLocation(
        {
          latitude: eLat,
          longitude: eLng,
          accuracy: eAcc,
          speed: eSpeed,
        },
        polygon,
      );
      zone = evaluation.zone;
      unknownReason = evaluation.reason;
      distanceToBorderMeters = evaluation.distanceMeters;
      lowAccuracy = !manualGps && zone === 'UNKNOWN' && evaluation.reason === 'LOW_ACCURACY';
      if (zone !== 'UNKNOWN') {
        toneFrequencyHz = evaluation.toneFrequencyHz;
        inFence = !(zone === 'RED' || zone === 'ESCAPE');
        isOutside = !inFence;
      }
      // The zone of THIS sample (also when it is history): a stored sample knows where the animal was at that time.
      const sampleOutside = zone !== 'UNKNOWN' && !inFence;

      // The animal row moves FORWARD only, decided by ONE conditional statement (lastSeenAt older than this sample), not by the
      // read at the start of the request: a live packet and a queued one racing each other cannot take lastSeenAt, the position
      // or the outside flag backwards. Whatever lost (or was already behind) is "stale": no signals, no alert changes.
      // The pulse is NOT part of that statement: it has its own forward-only condition (lastHeartRateAt), because the two clocks differ
      // (a pulse-only ping moves lastHeartRateAt but not lastSeenAt, so a delayed fix is newer than the position and older than the pulse).
      // A fix that lost the position race (stale) may still carry the newest pulse; a retried packet (duplicate) writes nothing.
      if (!manualGps && !lowAccuracy) {
        if (!stale) {
          positionMoved = await this.advanceAnimal(animal.id, pingTime, rerun, {
            lastLatitude: lat,
            lastLongitude: lng,
            lastAccuracy: acc,
            lastSeenAt: liveAt,
            isOutsideGeofence: zone !== 'UNKNOWN' ? isOutside : prevOutside,
          });
          if (!positionMoved) stale = true;
          else if (device.farmId) this.alertPending.add(device.deviceId);
        }
        if (hr !== null && !duplicate) await this.advancePulse(animal.id, hr, pingTime, rerun);
      }

      // A GPS_LOST alert can only be open if an earlier fix was unreliable (or nothing is known yet, e.g.
      // after a restart). ANY reliable fix closes it, whatever its zone (also UNKNOWN: no / invalid boundary).
      if (!manualGps && !stale) {
        if (lowAccuracy) {
          gpsLostMaybeOpen = true;
        } else if (evaluation.isReliable && device.farmId && gpsLostMaybeOpen) {
          await this.alertsService.resolveGpsLost(animal.id);
          gpsLostMaybeOpen = false;
        }
      }

      if (zone === 'UNKNOWN' && !stale && !duplicate && !historical) this.episodeInterrupt(animal.id, nowMs);
      if (zone !== 'UNKNOWN') {
        const epExisted = this.episodes.has(animal.id); // the first ping of an animal (also after a restart) only opens the episode: the normal cooldown applies
        const escalationBase =
          !stale &&
          !duplicate &&
          !historical &&
          this.episodeEscalation(animal.id, zone, nowMs, this.numNonNeg('ESCALATION_RESET_SEC', DEFAULT_ESCALATION_RESET_SEC) * 1000);

        // Cue retry (Wi-Fi / legacy only): the collar's gate discarded the cue of the previous reply (the animal had moved since the submitted
        // position), so that cue was ISSUED here but never PLAYED. The flag is a claim by the client, so it is believed only within narrow bounds:
        // a cue must have been issued to THIS animal at most CUE_RETRY_WINDOW_MS ago, and at most CUE_RETRY_MAX retries follow one ordinary cue
        // (a client that always sends the flag gains nothing beyond that). A retry goes out at once (no cooldown, no repeat window) but is NOT
        // recorded and NOT counted against the daily limits: it replaces a cue that was already counted when it was issued. The limits still
        // apply to it (a level that reached its limit stays suppressed). It leaves the repeat clocks alone: they follow the ordinary cues.
        let cueRetry = false;
        if (dto.cueRetry === true && !stale && !duplicate && !historical && transport !== 'CELL' && transport !== 'LORA') {
          const ep = this.episodes.get(animal.id);
          if (ep && ep.lastCueAt !== null && nowMs - ep.lastCueAt <= CUE_RETRY_WINDOW_MS && ep.retries < CUE_RETRY_MAX) cueRetry = true;
        }

        // GREEN: none; YELLOW: sound; ORANGE/RED: sound+vibration; ESCAPE: none (anti-panic).
        sound = zone === 'YELLOW' || zone === 'ORANGE' || zone === 'RED';
        vibrate = zone === 'ORANGE' || zone === 'RED';
        if (controlMode === 'MANUAL' || stale || duplicate || historical || transport === 'LORA') {
          // MANUAL: no automatic zone signals, only the operator's commands. A stale or retried ping never
          // delivers (or records) a signal either. LORA: the collar itself decides (zoneAuthority COLLAR, or shadow mode
          // with no signals) and reports what it delivered as `events` (recorded above, once). The server's prediction is
          // not an instruction to actuate and is neither recorded nor counted against the daily limit.
          sound = false;
          vibrate = false;
          toneFrequencyHz = 0;
        } else if (device.farmId) {
          // Signals are episodic (cooldown per kind) and subject to the daily limits: a level that
          // reached its limit is suppressed and an alert is raised. A signal inside the cooldown is
          // simply not repeated (not a suppression).
          // Wi-Fi / legacy: the 5 s near-border cadence is for noticing the animal, not for repeating stimuli. A cue of a zone is allowed when the
          // last cue of THAT zone is older than its window (RED 60 s, YELLOW / ORANGE 300 s each): a heavier zone entered after a quiet window
          // cues at once (so does a second approach to the fence), a standing animal gets one cue per window per zone. Daily limits and the
          // ESCAPE silence apply as before. WIFI_SIGNAL_REPEAT_*_SEC = 0: the old cooldown only. SignalEvent rows mean "issued by the server in a
          // reply", not "played by the collar" (the collar's gate may discard a cue; its retry is not recorded again).
          // CELL, and Wi-Fi / legacy with the repeat window set to 0, keep the old episode rule (rank + 60 s of confirmed GREEN) and the plain cooldown.
          const perLevel = transport !== 'CELL' && this.wifiRepeatSec(zone) > 0;
          const gateOpen = !perLevel || this.repeatAllowed(animal.id, zone, nowMs);
          const heldBack = perLevel && !cueRetry && !gateOpen;
          // Bypass of the per-kind cooldown: per-level rule: a heavier zone than the last cue (ORANGE -> RED) or a retry; old rule: the episode's rank.
          const escalation = perLevel ? cueRetry || (gateOpen && epExisted && this.heavierThanLastCue(animal.id, zone)) : escalationBase;
          if (heldBack) {
            sound = false;
            vibrate = false;
            toneFrequencyHz = 0;
          }
          const limited = heldBack
            ? { sound: false, vibrate: false, suppressed: false }
            : await this.signals.applyLimits({
                farmId: device.farmId,
                timezone: device.farm?.timezone ?? 'Asia/Aqtau',
                animal: { id: animal.id, name: animal.name, isDemo: !!animal.isDemo },
                deviceId: device.deviceId,
                sound,
                vibrate,
                now,
                record: !cueRetry,
                cooldownSec,
                // A heavier zone than the last cue (or a retry) is delivered at once, inside the per-kind cooldown.
                escalation,
              });
          if (!heldBack && (limited.sound || limited.vibrate)) {
            if (cueRetry) { const ep = this.episodes.get(animal.id); if (ep) ep.retries++; }
            else this.noteCue(animal.id, zone, nowMs);
          }
          if (limited.suppressed) suppressedBy = 'SIGNAL_LIMIT';
          if (!limited.sound) toneFrequencyHz = 0;
          sound = limited.sound;
          vibrate = limited.vibrate;
        }

        if (stale) {
          // Out of order: the live state and its alerts stay as they are. A QUEUED sample that left the base while the animal
          // was outside is still part of the history, though: it gets its breach alert (with the event time), see recordHistoricBreach.
          if (historical && sampleOutside && !duplicate && !seqDuplicate && !manualGps && device.farmId) {
            await this.alertsService.recordHistoricBreach({
              farmId: device.farmId,
              animalId: animal.id,
              animalName: animal.name,
              deviceId: device.deviceId,
              latitude: eLat,
              longitude: eLng,
              isDemo: !!animal.isDemo,
              occurredAt: pingTime,
            });
          }
        } else if (isOutside) {
          // The animal escaped: tighter ping interval (min with the live one, below).
          outside = true;
          if (device.farmId && (!prevOutside || unsure || nowMs - alertCheckedAt >= ALERT_RECHECK_MS)) {
            alertCheckedAt = nowMs;
            await this.alertsService.triggerGeofenceBreach({
              farmId: device.farmId,
              animalId: animal.id,
              animalName: animal.name,
              deviceId: device.deviceId,
              latitude: eLat,
              longitude: eLng,
              isDemo: !!animal.isDemo,
              freshBreach: !prevOutside,
              ...(historical && { occurredAt: pingTime }),
            });
          }
        } else if ((prevOutside || unsure) && device.farmId) {
          // The animal is back in the zone
          await this.alertsService.resolveGeofenceBreach({
            farmId: device.farmId,
            animalId: animal.id,
            animalName: animal.name,
            deviceId: device.deviceId,
            latitude: eLat,
            longitude: eLng,
            isDemo: !!animal.isDemo,
          });
        }
      } else if (lowAccuracy && device.farmId && !stale) {
        if (!st || !st.lowAccuracy || nowMs - alertCheckedAt >= ALERT_RECHECK_MS) {
          alertCheckedAt = nowMs;
          await this.alertsService.triggerGpsLost({
            farmId: device.farmId,
            animalId: animal.id,
            animalName: animal.name,
            deviceId: device.deviceId,
            isDemo: !!animal.isDemo,
            ...(historical && { occurredAt: pingTime }),
          });
        }
      }
      if (positionMoved) this.alertPending.delete(device.deviceId);

      if (!stale) {
        if (manualGps) {
          // The animal's position is the operator's point (written by PUT manual-position): a ping only
          // keeps the pulse (and the outside flag in step with the zone).
          const data: Record<string, unknown> = {};
          if (hr !== null) Object.assign(data, { lastHeartRate: hr, lastHeartRateAt: pingTime });
          if (zone !== 'UNKNOWN' && isOutside !== prevOutside) data.isOutsideGeofence = isOutside;
          if (Object.keys(data).length) await this.prisma.animal.update({ where: { id: animal.id }, data });
        } else if (lowAccuracy) {
          // The firmware repeats the LAST KNOWN position with accuracy 999 when it loses the fix: it is not
          // a new position, so the animal's position and lastSeenAt stay as they were. Only the pulse is kept
          // (and only if it is newer than the stored one).
          if (hr !== null) await this.advancePulse(animal.id, hr, pingTime, rerun);
        }
      } else if (lowAccuracy && hr !== null && !duplicate) {
        // An out-of-order repeat of the last position: the position is not touched, the pulse keeps its own forward-only rule.
        await this.advancePulse(animal.id, hr, pingTime, rerun);
      }
    }

    // Pulse-only ping: keep the latest pulse, no zone logic, no signals, no GPS alerts.
    if (animal && !evalFix && hr !== null && !timeUnknown) {
      await this.advancePulse(animal.id, hr, pingTime, rerun);
    }

    // Device status: last contact is the server receive time. Written when the status changes or at most
    // every DEVICE_WRITE_MIN_MS (a 1 s ping loop must not rewrite the row every second).
    const lastBeat = device.lastHeartbeatAt ? new Date(device.lastHeartbeatAt).getTime() : 0;
    const wasOffline = device.status === DeviceStatus.OFFLINE;
    // Config acknowledgement and the (bootId, seq) high-water mark, ONE atomic conditional write (never the throttled one below).
    // Only a packet authenticated by a base of the device's OWN farm may acknowledge a config (a Wi-Fi ping knows just the 8-digit
    // code, and could otherwise fake the confirmation of a fence removal); other packets may carry cfgVersion but it changes nothing.
    // The ack is taken only when the packet is NEWER than the last accepted one by (bootId, seq) and the version is not above the
    // one issued; a newer packet may report a LOWER version (a re-provisioned collar that lost its config). lastSeq / lastBootId
    // only move forward. Re-run of the same packet (a taken-over claim) may repeat its own write (lte).
    let cfgAckChanged = false;
    if (touchDevice && extended && gateway && hasSeq && device.farmId && device.farmId === gateway.farmId) {
      const boot = BigInt(dto.bootId as number);
      const seq = dto.seq as number;
      const newer = {
        OR: [
          { lastBootId: null },
          { lastBootId: { lt: boot } },
          { lastBootId: boot, OR: [{ lastSeq: null }, { lastSeq: rerun ? { lte: seq } : { lt: seq } }] },
        ],
      };
      let acked = false;
      let advanced = false;
      if (dto.cfgVersion !== undefined) {
        const r = await this.prisma.device.updateMany({
          where: { id: device.id, AND: [newer, { cfgVersion: { gte: BigInt(dto.cfgVersion) } }] },
          data: { lastSeq: seq, lastBootId: boot, cfgAckVersion: BigInt(dto.cfgVersion), cfgAckAt: now },
        });
        acked = r.count === 1;
        advanced = acked;
      }
      if (!acked) advanced = (await this.prisma.device.updateMany({ where: { id: device.id, AND: [newer] }, data: { lastSeq: seq, lastBootId: boot } })).count === 1;
      cfgAckChanged = acked && (rerun || device.cfgAckVersion === null || device.cfgAckVersion === undefined || Number(device.cfgAckVersion) !== dto.cfgVersion);
      // lora-safety: a refusal (CONFIG_ACK status 1..4) of the version the server issues now. Only from a packet that is NEWER than the
      // last accepted one (an old / duplicate packet cannot re-raise it). The confirmed version (cfgAckVersion) is not touched.
      if (advanced && dto.ackCfg !== undefined && dto.ackCfgStatus !== undefined && dto.ackCfgStatus !== 0) {
        await this.rejections.record(device, { version: dto.ackCfg, status: dto.ackCfgStatus, reportedVersion: dto.cfgVersion });
      }
    }
    // Cell voltage (migration 0024): the pair (mv, time of the sample) is written by ONE conditional UPDATE and only from a measurement
    // NEWER than the stored one, whatever the order the packets are processed in. A packet without a value writes nothing, an older or
    // equal one changes nothing. Not part of the throttled device write below (the time is the sample's, never the heartbeat's).
    let voltageNewer = false;
    if (extended && dto.batteryMv !== undefined && !seqDuplicate && !duplicate && isValidBatteryMv(dto.batteryMv)) {
      const prevAt = device.batteryMeasuredAt ? new Date(device.batteryMeasuredAt).getTime() : null;
      // The snapshot only saves a write when it already holds something newer; the UPDATE below decides.
      if (prevAt === null || prevAt < liveAt.getTime() || (rerun && prevAt <= liveAt.getTime())) {
        const r = await this.prisma.device.updateMany({
          where: { id: device.id, OR: [{ batteryMeasuredAt: null }, { batteryMeasuredAt: rerun ? { lte: liveAt } : { lt: liveAt } }] },
          data: { lastBatteryMv: dto.batteryMv, batteryMeasuredAt: liveAt, batterySource: transport },
        });
        voltageNewer = r.count === 1;
      }
    }
    // Protection state (migration 0027): driven ONLY by a live packet (not queued, clock valid, not a duplicate) and only when its sample is
    // NEWER than the one that drove the stored state, so a backfill or an out-of-order packet adds history (the telemetry row) but never
    // changes the current state. The write is OPTIMISTIC: its condition is the exact stored protectionStateAt the decision was derived
    // from (both columns are always written together), so a concurrent packet cannot be overwritten with a `since` computed from an old
    // read; on a lost race the row is re-read and the decision redone (bounded). A re-run (taken-over claim) uses the first run's sample time.
    let protection: { newer: boolean; since: Date | null; weakBefore: boolean; sampleAtMs: number } = { newer: false, since: null, weakBefore: false, sampleAtMs: liveAt.getTime() };
    if (extended && gateway && dto.protectionWeak !== undefined && !historical && !timeUnknown && !seqDuplicate && !duplicate) {
      const sampleAt = rerun && pingTime.getTime() > nowMs + LIVE_TIME_FUTURE_TOLERANCE_MS ? new Date(nowMs + LIVE_TIME_FUTURE_TOLERANCE_MS) : rerun ? pingTime : liveAt;
      const windowMs = protectionWindowMs(device);
      const refreshMs = Math.min(PROTECTION_REFRESH_MS, windowMs / 3);
      const parse = (r: any) => ({ since: r?.protectionWeakSince ? new Date(r.protectionWeakSince) : null, at: r?.protectionStateAt ? new Date(r.protectionStateAt) : null });
      let cur = parse(device);
      for (let attempt = 0; attempt < 4; attempt++) {
        if (cur.at && !(cur.at.getTime() < sampleAt.getTime() || (rerun && cur.at.getTime() <= sampleAt.getTime()))) break; // not newer: history only
        const continuing = !!cur.since && !!cur.at && sampleAt.getTime() - cur.at.getTime() <= windowMs;
        const since = dto.protectionWeak ? (continuing ? cur.since : sampleAt) : null;
        const weakBefore = cur.since !== null;
        const unchanged = !rerun && !!cur.at && (since?.getTime() ?? null) === (cur.since?.getTime() ?? null) && sampleAt.getTime() - cur.at.getTime() < refreshMs;
        if (unchanged) { protection = { newer: true, since, weakBefore, sampleAtMs: sampleAt.getTime() }; break; } // same state, time still recent: no write
        const r = await this.prisma.device.updateMany({
          where: { id: device.id, protectionStateAt: cur.at === null ? null : { equals: cur.at } },
          data: { protectionStateAt: sampleAt, protectionWeakSince: since },
        });
        if (r.count === 1) { protection = { newer: true, since, weakBefore, sampleAtMs: sampleAt.getTime() }; break; }
        if (attempt === 3) throw new Error('protection state: lost the update race 4 times'); // the claim is released, the base retries
        cur = parse(await this.prisma.device.findFirst({ where: { id: device.id }, select: { protectionWeakSince: true, protectionStateAt: true } }));
      }
    }
    if (touchDevice && (device.status !== DeviceStatus.ONLINE || nowMs - lastBeat >= DEVICE_WRITE_MIN_MS)) {
      const linkData: Record<string, unknown> = {};
      if (extended) {
        if (gateway) {
          Object.assign(linkData, {
            lastTransport: transport, lastGatewayId: gateway.id,
            ...(dto.rssi !== undefined && { lastRssi: dto.rssi }), ...(dto.snr !== undefined && { lastSnr: dto.snr }),
          });
        }
        if (dto.activity !== undefined) linkData.lastActivity = dto.activity;
        if (dto.temperatureC !== undefined) linkData.lastTemperatureC = dto.temperatureC;
        if (dto.autonomous === true) linkData.autonomousSince = device.autonomousSince ?? now;
        if (dto.autonomous === false) linkData.autonomousSince = null;
      }
      await this.prisma.device.update({
        where: { id: device.id },
        data: {
          signal: dto.signal ?? (gateway && dto.rssi !== undefined ? Math.round(dto.rssi) : null),
          status: DeviceStatus.ONLINE,
          lastHeartbeatAt: now,
          ...linkData,
        },
      });
    }

    // The collar is heard again: close its DEVICE_OFFLINE alert. An alert can only be open if the offline
    // watcher marked the device OFFLINE (or, for alerts raised before that mark existed, the silence
    // lasted longer than the offline threshold).
    const offlineThresholdMs = this.num('OFFLINE_AFTER_MISSED_PINGS', 3) * normalInterval * 1000;
    // The first ping after a process restart (no track entry) also checks: the watcher's mark may predate it.
    if (touchDevice && animal && device.farmId && (wasOffline || rerun || !st || (lastBeat > 0 && nowMs - lastBeat > offlineThresholdMs))) {
      await this.alertsService.restoreDevice({
        farmId: device.farmId,
        animalId: animal.id,
        animalName: animal.name,
        deviceId: device.deviceId,
        isDemo: !!animal.isDemo,
      });
    }

    // Record a Telemetry point only when it adds information: the zone changed, a breach / return /
    // GPS_LOST transition happened, a pulse appeared, or TELEMETRY_STORE_MIN_SEC passed since the last row.
    // (The live stream below carries every FRESH ping; stale, retried and queued ones are not broadcast.)
    const fresh = evalFix && !stale;
    const changed =
      fresh &&
      !!st &&
      (st.zone !== zone || (!!animal && isOutside !== prevOutside) || st.lowAccuracy !== lowAccuracy);
    const heartRateAppeared = hr !== null && !(st?.hadHeartRate);
    const store =
      !duplicate &&
      (claimedRowId !== null || !st || nowMs - st.storedAt >= storeMinMs || changed || heartRateAppeared || !!dto.events?.length);
    if (claimedRowId !== null) {
      // The row was written when the (bootId, seq) key was claimed; the zone result and `processedAt` are added at the very end.
    } else if (store) {
      await this.prisma.telemetry.create({
        data: {
          deviceId: device.deviceId,
          animalId: animal?.id,
          latitude: hasFix ? lat : null,
          longitude: hasFix ? lng : null,
          accuracy: hasFix ? acc : null,
          signal: dto.signal,
          heartRate: hr,
          satellites: dto.satellites ?? null,
          isOutsideGeofence: isOutside,
          timestamp: pingTime,
          ...extras,
          ...(await provenance()),
        },
      });
    }

    this.track.set(device.deviceId, {
      seenAt: nowMs,
      zone: fresh ? zone : st?.zone ?? null,
      lowAccuracy: fresh ? lowAccuracy : st?.lowAccuracy ?? false,
      gpsLostMaybeOpen,
      hadHeartRate: hr !== null,
      storedAt: store ? nowMs : st?.storedAt ?? 0,
      alertCheckedAt,
    });

    // Ping cadence: unclaimed -> slow; a claimed collar of a farm somebody watches (live) -> fast;
    // otherwise normal. An escaped animal gets the emergency interval, but never longer than the live one.
    const baseInterval = !claimed
      ? unclaimedInterval
      : this.live.isLive(device.farmId, lingerSec)
        ? liveInterval
        : normalInterval;
    let nextInterval = outside ? Math.min(baseInterval, emergencyInterval) : baseInterval;
    let nearBorderSec: number | undefined;
    let acceptedRetry = false;
    let nearBorderPrioritySec: number | undefined;
    // hardware-v1 (2.8): LoRa never goes under max(60 s, the base's minIntervalSec) and its live mode is capped;
    // a cellular collar has its own floor. WIFI (and a legacy ping) keeps the computation above, 1 s live included.
    const intervalEnv = (k: string) => this.configService.get<string>(k);
    // Real traffic of the Wi-Fi / legacy collars of the farm (every request counts: events, protective timer, live viewing), for farmPacing.
    if (transport !== 'LORA' && transport !== 'CELL' && claimed && !historical) this.noteArrival(device.farmId, device.deviceId, nowMs);
    if (transport === 'LORA') {
      const ti = transportIntervals(intervalEnv);
      nextInterval = loraNextInterval(ti, {
        gatewayMinSec: gateway?.minIntervalSec,
        live: claimed && this.loraLive(device.farmId, lingerSec, ti.loraLiveMax),
        outside: outside && !historical,
        pollSecOverride: device.pollSecOverride,
      });
    } else if (transport === 'CELL') {
      nextInterval = Math.max(nextInterval, transportIntervals(intervalEnv).cellMin);
    } else if (claimed && !historical && !manualGps) {
      // WIFI / legacy collar near or over the border (YELLOW, ORANGE, RED): a short cadence, so that a step across the line, a return
      // and the signal that follows are seen within seconds instead of after the normal (300 s) or the emergency (60 s) wait.
      // Stretched while many collars of the farm send fast (shared-IP budget, see farmPacing): every collar that really sends at a short
      // cadence counts (near the border, on its own protective timer while GREEN, watched live), from its OBSERVED arrivals.
      // The retry of a packet whose reply was lost (duplicate) and the retry of a packet that was ACCEPTED but whose row was not stored
      // (throttled history; the animal already carries this timestamp) get the cadence of the CURRENT zone too: not 300 s, and no signal.
      // A stale (older) packet, a queued one, a manual-position one and a sample without a usable fix never shorten the cadence.
      // LoRa (60 s floor, radio budget) and cellular (its own floor) are decided above and unchanged.
      const lastSeenMs = animal?.lastSeenAt ? new Date(animal.lastSeenAt).getTime() : NaN;
      acceptedRetry = !duplicate && stale && hasFix && lastSeenMs === pingTime.getTime();
      if (fresh || duplicate || acceptedRetry) {
        const cadenceZone: ZoneName = fresh ? zone : (st?.zone ?? zone);
        const near = cadenceZone === 'YELLOW' || cadenceZone === 'ORANGE' || cadenceZone === 'RED';
        const watched = this.live.isLive(device.farmId, lingerSec);
        const floorSec = this.num('WIFI_ZONE_PING_INTERVAL_SEC', 5);
        // ONE rule: the cadence this collar really gets (live 1 s, near the border 5 s) is
        // stretched by the farm pacing, whatever the reason for the fast cadence. A collar that sends fast for none of these reasons is untouched.
        let chosen = nextInterval;
        if (near) chosen = Math.min(chosen, floorSec);
        const wants = near || watched;
        const pace = this.farmPacing(device.farmId, device.deviceId, wants, device.lastIssuedIntervalSec ?? 0, nowMs);
        if (wants) nextInterval = Math.max(chosen, pace.short ? pace.sec : 0);
        // Only a STRETCHED cadence is announced: a lone collar gets exactly the body it got before (golden test), and its own protective timer
        // (5 s default) already equals the floor.
        if (pace.short && pace.sec > floorSec) { nearBorderSec = pace.sec; nearBorderPrioritySec = pace.prioritySec; }
      }
    }
    // The offline threshold of a Wi-Fi / cellular collar follows the interval last issued to it (3 x); a LoRa collar uses its confirmed cadence instead (see intervals.ts).
    if (extended && touchDevice && device.lastIssuedIntervalSec !== nextInterval) {
      await this.prisma.device.update({ where: { id: device.id }, data: { lastIssuedIntervalSec: nextInterval } });
      device.lastIssuedIntervalSec = nextInterval;
    }

    let warningMessage: string;
    switch (transport === 'LORA' && zone !== 'UNKNOWN' ? 'COLLAR_DECIDES' : zone) {
      case 'COLLAR_DECIDES':
        warningMessage =
          zone === 'GREEN' ? 'Zone GREEN: safe grazing.'
          : zone === 'ESCAPE' ? `Zone ESCAPE (${distanceToBorderMeters} m outside).`
          : `Zone ${zone}: ${distanceToBorderMeters} m ${zone === 'RED' ? 'outside the border' : 'to the border'}.`;
        warningMessage += ' LoRa collar: signals are decided and reported by the collar itself.';
        break;
      case 'GREEN':
        warningMessage = 'Zone GREEN: safe grazing. No signals.';
        break;
      case 'YELLOW':
        warningMessage = `Zone YELLOW: warning, ${distanceToBorderMeters} m to the border. Sound signal (${toneFrequencyHz} Hz).`;
        break;
      case 'ORANGE':
        warningMessage = `Zone ORANGE: near the border (${distanceToBorderMeters} m). Sound (${toneFrequencyHz} Hz) and vibration.`;
        break;
      case 'RED':
        warningMessage = `Zone RED: outside the border (${distanceToBorderMeters} m). Sound (${toneFrequencyHz} Hz) and vibration.`;
        break;
      case 'ESCAPE':
        warningMessage = `Zone ESCAPE (${distanceToBorderMeters} m outside): signals disabled to avoid panic.`;
        break;
      default:
        warningMessage =
          unknownReason === 'NO_FIX'
            ? 'Zone UNKNOWN: no GPS fix. No signals.'
            : unknownReason === 'LOW_ACCURACY'
            ? 'Zone UNKNOWN: GPS fix is not reliable. No signals.'
            : unknownReason === 'INVALID_BOUNDARY'
              ? 'Zone UNKNOWN: the boundary is invalid. No signals.'
              : 'Zone UNKNOWN: no boundary is set for this animal. No signals.';
    }

    if (controlMode === 'MANUAL' && zone !== 'UNKNOWN') {
      warningMessage = `Mode MANUAL: zone ${zone}, automatic signals are off.`;
    }
    if (unknownReason === 'NO_MANUAL_POSITION' && zone === 'UNKNOWN') {
      warningMessage = 'Zone UNKNOWN: mode GPS_MANUAL, no manual position set yet. No signals.';
    }

    if (timeUnknown) warningMessage = 'Zone UNKNOWN: the sample time is unknown, stored as history. No signals.';
    if (!device.farmId) warningMessage = 'Device not claimed yet';

    if (suppressedBy) warningMessage += ' Some signals are suppressed by the daily limit.';

    // Deliver at most one queued command per ping. A delivered command stays PENDING and is re-delivered
    // (same id, the firmware ignores a repeated id) until it was delivered COMMAND_MAX_DELIVERIES times or
    // COMMAND_REDELIVER_WINDOW_MS passed since its first delivery, then it is marked EXECUTED: a reply that
    // was lost to a client timeout does not lose the command.
    let command: DeviceTelemetryResponseDto['command'];
    for (let i = 0; i < 5 && !command && transport !== 'LORA'; i++) {
      const pending: any = await this.prisma.deviceCommand.findFirst({
        where: { deviceId: device.deviceId, status: 'PENDING', command: { in: ['TEST_SOUND', 'TEST_SPEAKER', 'TEST_BUZZER', 'TEST_VIBRATION'] } },
        orderBy: { createdAt: 'asc' },
      });
      if (!pending) break;
      // A test signal is only meaningful right now: one queued long ago (the collar was away) is expired, not delivered.
      if (pending.createdAt && nowMs - new Date(pending.createdAt).getTime() > testCommandTtlSec(device) * 1000) {
        await this.prisma.deviceCommand.updateMany({
          where: { id: pending.id, status: 'PENDING' },
          data: { status: 'EXPIRED' },
        });
        continue;
      }
      const count: number = pending.deliveryCount ?? 0;
      const firstAt: number | null = pending.deliveredAt ? new Date(pending.deliveredAt).getTime() : null;
      if (count >= COMMAND_MAX_DELIVERIES || (count >= 1 && firstAt !== null && nowMs - firstAt > COMMAND_REDELIVER_WINDOW_MS)) {
        // Done: close it without delivering again and look at the next one.
        await this.prisma.deviceCommand.updateMany({
          where: { id: pending.id, status: 'PENDING' },
          data: { status: 'EXECUTED', executedAt: now },
        });
        continue;
      }
      const delivery = count + 1;
      const claimedCmd = await this.prisma.deviceCommand.updateMany({
        where: { id: pending.id, status: 'PENDING', deliveryCount: count },
        data: {
          deliveryCount: delivery,
          deliveredAt: pending.deliveredAt ?? now,
          ...(delivery >= COMMAND_MAX_DELIVERIES && { status: 'EXECUTED', executedAt: now }),
        },
      });
      if (claimedCmd.count === 1) command = { id: pending.id, type: pending.command as any };
      break; // a lost race (a parallel ping took this delivery): none this ping
    }

    // hardware-v1: a LoRa collar's commands are radio commands (cmdSeq): the ack of the previous one is applied, then the
    // oldest outstanding one is handed to the base (SENT). It becomes EXECUTED only through a later ackCmd.
    if (transport === 'LORA') command = await this.loraCommandStep(device, dto, { seqDuplicate, historical, now });

    // The live stream is the CURRENT state: clients apply an event as it is (position, lastSeenAt), so an old sample must never
    // be broadcast. Not broadcast: a retried packet, a stale one (not newer than the animal's lastSeenAt, or one that lost the
    // forward-only update), and a queued (historical) one that did not become the animal's newest position. Everything else
    // stays: a fresh live packet (also with a low accuracy or an UNKNOWN zone), a pulse-only ping, a GPS_MANUAL packet.
    const broadcastable = !duplicate && !stale && !timeUnknown && !(historical && !positionMoved);
    if (broadcastable) try {
      // The pulse of this ping, or the stored one while it is still fresh (<= 120 s); never an old value.
      let streamHr: number | null = hr;
      let streamHrAt: string | null = hr != null ? pingTime.toISOString() : null;
      if (hr == null) {
        const stored = TelemetryService.freshStoredHeartRate(device.animal, nowMs);
        if (stored) {
          streamHr = stored.value;
          streamHrAt = stored.at;
        }
      }
      const pulseThreat = computePulseThreat(device.animal?.species, streamHr);
      // GPS_MANUAL: the streamed position is the operator's point, not the collar's GPS.
      const evLat = manualGps ? manualLat : typeof dto.latitude === 'number' && isFinite(dto.latitude) ? dto.latitude : null;
      const evLng = manualGps ? manualLng : typeof dto.longitude === 'number' && isFinite(dto.longitude) ? dto.longitude : null;
      const iso = (v: any): string | null => (v ? new Date(v).toISOString() : null);
      const streamPositionAt: string | null = manualGps
        ? (hasManual ? iso(device.manualPositionAt) ?? iso(device.controlModeSince) : null)
        : evalFix && !lowAccuracy && (positionMoved || (!animal && !historical)) ? pingTime.toISOString() : null;
      this.telemetryEvents$.next({
        farmId: device.farmId ?? null,
        deviceId: device.deviceId,
        code: device.code ?? null,
        animalId: device.animal?.id || device.animalId || null,
        animalName: device.animal?.name || null,
        heartRate: streamHr,
        lastHeartRateAt: streamHrAt,
        pulseThreat,
        latitude: evLat,
        longitude: evLng,
        accuracyM: manualGps ? (hasManual ? 0 : null) : dto.accuracy ?? null,
        zone,
        inFence,
        distanceToBorderMeters,
        sound,
        vibrate,
        lastSeenAt: liveAt.toISOString(),
        positionAt: streamPositionAt,
        serverTime: now.toISOString(),
        rssi: dto.signal ?? dto.rssi ?? null,
        controlMode,
        positionSource: manualGps ? 'MANUAL' : 'GPS',
      });
    } catch (e) {
      this.logger.warn(`Failed to broadcast telemetry event: ${(e as Error).message}`);
    }

    // hardware-v1: a request that used a new field (or a base key) learns the real config version; a legacy
    // ping keeps the old constant and gets no `cfg`, so its response is byte for byte what it was.
    let configVersion = 1;
    let cfg: DeviceTelemetryResponseDto['cfg'];
    if (extended) {
      cfg = await this.collarConfig.telemetryCfg(device, dto.cfgVersion, nowMs);
      configVersion = cfg.version;
    }

    if (extended && gateway && device.farmId && !seqDuplicate) {
      // The age after which an unconfirmed config is "stale" counts in the cadence the collar is KNOWN to keep: for LoRa the confirmed one
      // (the HTTP nextInterval never reaches it over the radio, and is shortened while a map is open), otherwise the interval it was told.
      const staleBasisSec = transport === 'LORA' ? loraConfirmedCadenceSec(device, transportIntervals(intervalEnv)) : nextInterval;
      await this.linkAlerts(device, dto, { cfg, historical, staleBasisSec, cfgAckChanged, nowMs, rerun, voltageNewer, protection });
    }

    // Everything the packet causes has run: complete the claim. From now on a copy of it is a plain duplicate.
    if (claimedRowId !== null) {
      await this.prisma.telemetry.update({
        where: { id: claimedRowId },
        data: { isOutsideGeofence: isOutside, processedAt: new Date() },
      });
      handle.claimedId = null;
    }

    return {
      success: true,
      mode: device.farm?.dataMode === 'AUTO' ? 'AUTO' : device.farm?.dataMode === 'MANUAL' ? 'PILOT' : 'REAL',
      serverTime: now.toISOString(),
      nextInterval,
      configVersion,
      ...(cfg && { cfg }),
      command,
      inFence,
      zone,
      distanceToBorderMeters,
      toneFrequencyHz,
      sound,
      vibrate,
      vibrateDurationMs: vibrate ? 3000 : 0,
      suppressedBy,
      warningMessage,
      controlMode,
      ...(nearBorderSec !== undefined && { nearBorderIntervalSec: nearBorderSec }),
      ...(nearBorderPrioritySec !== undefined && { nearBorderPriorityIntervalSec: nearBorderPrioritySec }),
      // Capability flag: this server applies the repeat policy and the pacing (a collar that does not see it keeps its old timer-only cadence).
      ...(transport !== 'LORA' && transport !== 'CELL' && { wifiPolicyVersion: 2 }),
      // The cue gate of the collar: how far it may have moved from the submitted position before this cue could change, and (outside) the ESCAPE speed.
      ...(transport !== 'LORA' && transport !== 'CELL' && hasFix && !manualGps && !historical && fresh && this.cueSlackM(zone, distanceToBorderMeters ?? null) !== undefined && {
        cueSlackM: this.cueSlackM(zone, distanceToBorderMeters ?? null),
        ...(zone === 'RED' && { cueEscapeKmh: CUE_ESCAPE_KMH }),
      }),
      // Whether the position of THIS packet was accepted (a duplicate or an accepted retry counts; a stale "received" one does not).
      ...(transport !== 'LORA' && transport !== 'CELL' && hasFix && !manualGps && !historical && { positionAccepted: !stale || duplicate || acceptedRetry }),
    };
  }

  /** Live (accelerated) mode of a LoRa collar: the farm is watched and the live session is younger than `maxSec`. */
  private loraLive(farmId: string, lingerSec: number, maxSec: number): boolean {
    if (!this.live.isLive(farmId, lingerSec)) return false;
    const since = this.live.liveSince(farmId);
    return since === null || this.live.now() - since < maxSec * 1000;
  }

  /** Ack of the previous radio command, expiry, and the next command for the base (LoRa pings only). */
  private async loraCommandStep(
    device: any,
    dto: DeviceTelemetryDto,
    ctx: { seqDuplicate: boolean; historical: boolean; now: Date },
  ): Promise<DeviceTelemetryResponseDto['command']> {
    const { seqDuplicate, historical, now } = ctx;
    if (dto.ackCmd !== undefined && !seqDuplicate) await this.commands.applyAck(device, dto.ackCmd, now, dto.ackCmdStatus ?? 0);
    await this.commands.expireDue(now, device.deviceId);
    await this.commands.expireLegacyOnLora(device.deviceId);
    if (historical || seqDuplicate) return undefined; // a queued packet's answer never reaches a collar
    const next = (await this.commands.nextForDevices([device.deviceId], now)).get(device.deviceId);
    if (!next) return undefined;
    // SENT is persisted before the answer leaves; a command that was cancelled meanwhile is not handed out.
    if (!(await this.commands.markSent(next, now))) return undefined;
    return DeviceCommandsService.wire(next) as any;
  }

  /**
   * COLLAR_AUTONOMOUS, CONFIG_STALE and BATTERY_LOW of a packet that came through a base. All dedupe per collar, so a re-run of the
   * packet is harmless. An error is NOT swallowed here: the packet's claim is released and the base retries it.
   */
  private async linkAlerts(
    device: any,
    dto: DeviceTelemetryDto,
    ctx: { cfg: DeviceTelemetryResponseDto['cfg']; historical: boolean; staleBasisSec: number; cfgAckChanged: boolean; nowMs: number; rerun: boolean; voltageNewer: boolean; protection: { newer: boolean; since: Date | null; weakBefore: boolean; sampleAtMs: number } },
  ): Promise<void> {
    const animal = device.animal;
    const who = { farmId: device.farmId as string, animalId: animal?.id ?? null, animalName: animal?.name ?? null, deviceId: device.deviceId as string, isDemo: !!animal?.isDemo };
    if (dto.autonomous === true && (dto.events?.length || dto.backfill === true)) {
      const ev = dto.events ?? [];
      const summary = {
        ...who,
        signals: ev.filter((e) => e.type === 'SIGNAL').length,
        breaches: ev.filter((e) => e.type === 'ZONE' && (e.zone === 'RED' || e.zone === 'ESCAPE')).length,
      };
      // A live packet, or a queued one while the collar is still autonomous (per its last live packet): the episode is open.
      // A queued one about a collar that is no longer autonomous is history: recorded as an episode that is already over, never as
      // an open alert nobody could close any more.
      if (!ctx.historical || device.autonomousSince) await this.alertsService.triggerCollarAutonomous(summary);
      else await this.alertsService.recordCollarAutonomousEpisode(summary);
    }
    if (dto.autonomous === false && !ctx.historical) await this.alertsService.resolveCollarAutonomous(device.deviceId);
    if (ctx.historical) return;
    // PROTECTION_WEAK: only from a live packet that became the stored state (an older / queued one raises and closes nothing). A report of
    // false closes the open alert; a report of true raises it once the weak run has held PROTECTION_WEAK_HOLD_MS (the 24 h limit is in the service).
    if (dto.protectionWeak !== undefined && ctx.protection.newer) {
      // Nothing to close when the snapshot had no weak state (saves a query per packet); a re-run always checks (the first run may have cleared the state and died before closing the alert).
      if (dto.protectionWeak === false) {
        if (ctx.rerun || ctx.protection.weakBefore) await this.alertsService.resolveProtectionWeak(who.farmId, device.deviceId);
      } else if (ctx.protection.since && ctx.protection.sampleAtMs - ctx.protection.since.getTime() >= PROTECTION_WEAK_HOLD_MS) {
        await this.alertsService.triggerProtectionWeak({ ...who, weakSince: ctx.protection.since }, new Date(ctx.nowMs));
      }
    }
    // CONFIG_STALE: on the link, but the collar still reports another version long after the change.
    const cfg = ctx.cfg;
    if (cfg && dto.cfgVersion !== undefined) {
      if (cfg.stale === false) {
        if (ctx.cfgAckChanged) await this.alertsService.resolveConfigStale(device.deviceId);
      } else if (cfg.stale && (cfg.hasFence || cfg.cleared) && device.cfgVersionAt) {
        const age = ctx.nowMs - new Date(device.cfgVersionAt).getTime();
        // A version the collar refused already has its own alert (at once, with the reason): no second, generic one on top of it.
        if (age > (2 * ctx.staleBasisSec + 600) * 1000 && !(await loadRejections(this.prisma, [device])).get(device.deviceId)) {
          await this.alertsService.triggerConfigStale(who);
        }
      }
    }
    // BATTERY_LOW only while COLLAR_BATTERY_ENABLED is on (the field is a 400 otherwise, so it is unset).
    // Only a measurement that became the stored one: an older packet after a newer one raises and closes nothing.
    if (dto.batteryMv !== undefined && ctx.voltageNewer) {
      const low = this.num('BATTERY_LOW_MV', 3500);
      if (dto.batteryMv <= low) await this.alertsService.triggerBatteryLow({ ...who, batteryMv: dto.batteryMv });
      else if (dto.batteryMv >= low + 150 && (ctx.rerun || (typeof device.lastBatteryMv === 'number' && device.lastBatteryMv < low + 150))) {
        await this.alertsService.resolveBatteryLow(device.deviceId);
      }
    }
  }

  /**
   * Claims (deviceId, bootId, seq) by inserting the row that owns it, BEFORE any side effect.
   * - inserted: this copy processes the packet (`duplicate: false`);
   * - the key exists and its row is `processedAt`-complete: a retransmission (`duplicate: true`, never freed, whatever the age);
   * - the key exists, is not complete and its claim is older than SEQ_CLAIM_TTL_MS: the first run died or threw (the claim was
   *   released); this copy takes the row over by compare-and-set on `claimedAt` and runs everything again (`takeover`);
   * - the key exists, is not complete and its claim is younger: the first copy may still be running: 503 + Retry-After, so the
   *   base keeps the packet queued (answering "duplicate" here would lose its side effects if that run is about to fail).
   */
  private async claimSeq(
    data: Record<string, any>,
    receivedAt: Date,
  ): Promise<{ duplicate: boolean; id: string | null; takeover?: { timestamp: Date; receivedAt: Date; prevOutside: boolean } }> {
    const now = Date.now();
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const row = await this.prisma.telemetry.create({ data: { ...data, createdAt: receivedAt, claimedAt: new Date(now), processedAt: null } as any });
        return { duplicate: false, id: row.id };
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
      }
      const existing: any = await this.prisma.telemetry.findFirst({
        where: { deviceId: data.deviceId, bootId: data.bootId, seq: data.seq },
        select: { id: true, processedAt: true, claimedAt: true, createdAt: true, timestamp: true, isOutsideGeofence: true },
      });
      if (!existing) continue; // it was deleted (released and cleaned) between the two statements: insert again
      if (existing.processedAt) return { duplicate: true, id: null };
      const claimedAt = new Date(existing.claimedAt ?? existing.createdAt).getTime();
      const age = now - claimedAt;
      if (age >= SEQ_CLAIM_TTL_MS) {
        const cas = await this.prisma.telemetry.updateMany({
          where: { id: existing.id, processedAt: null, OR: [{ claimedAt: null }, { claimedAt: { lte: new Date(now - SEQ_CLAIM_TTL_MS) } }] },
          data: { claimedAt: new Date(now) },
        });
        if (cas.count === 1) {
          return {
            duplicate: false,
            id: existing.id,
            takeover: { timestamp: new Date(existing.timestamp), receivedAt: new Date(existing.createdAt), prevOutside: !!existing.isOutsideGeofence },
          };
        }
        // somebody else took it over a moment ago: fall through to "busy"
      }
      const retryAfterSec = Math.min(5, Math.max(1, Math.ceil((SEQ_CLAIM_TTL_MS - Math.max(0, age)) / 1000)));
      throw new HttpException(
        { statusCode: 503, code: 'PACKET_IN_PROGRESS', message: 'Этот пакет уже обрабатывается, повторите позже', retryAfterSec },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    throw new HttpException({ statusCode: 503, code: 'PACKET_IN_PROGRESS', message: 'Этот пакет уже обрабатывается, повторите позже', retryAfterSec: 1 }, HttpStatus.SERVICE_UNAVAILABLE);
  }

  /**
   * The packet threw after it had claimed its key: make the claim takeable at once (claimedAt = epoch). The row stays: it holds the
   * first run's inputs (timestamp, receipt time, the animal's flag before the packet) that the re-run reuses.
   */
  private async releaseClaim(id: string): Promise<void> {
    try {
      await this.prisma.telemetry.updateMany({ where: { id, processedAt: null }, data: { claimedAt: new Date(0) } });
    } catch (e) {
      this.logger.warn(`could not release the claim of packet row ${id}: ${(e as Error).message}`);
    }
  }

  /**
   * Moves the animal to this sample only if the stored lastSeenAt is OLDER (one conditional UPDATE: the unique `id` plus a filter on
   * lastSeenAt; `lte` for a re-run of a taken-over claim, whose first run may already have written exactly this time). false = no row
   * matched, i.e. something newer got there first (Prisma answers P2025 for a conditional update that matched nothing).
   */
  private async advanceAnimal(animalId: string, at: Date, orEqual: boolean, data: Record<string, unknown>): Promise<boolean> {
    return this.guardedAnimalUpdate({ id: animalId, OR: [{ lastSeenAt: null }, { lastSeenAt: orEqual ? { lte: at } : { lt: at } }] }, data);
  }

  /** Keeps the newest pulse: written only if the stored pulse time is older (also one conditional UPDATE). */
  private async advancePulse(animalId: string, hr: number, at: Date, orEqual: boolean): Promise<void> {
    await this.guardedAnimalUpdate(
      { id: animalId, OR: [{ lastHeartRateAt: null }, { lastHeartRateAt: orEqual ? { lte: at } : { lt: at } }] },
      { lastHeartRate: hr, lastHeartRateAt: at },
    );
  }

  private async guardedAnimalUpdate(where: Record<string, unknown>, data: Record<string, unknown>): Promise<boolean> {
    try {
      await this.prisma.animal.update({ where: where as any, data });
      return true;
    } catch (e: any) {
      if (e?.code === 'P2025') return false;
      throw e;
    }
  }

  /**
   * Latest raw telemetry packets of a device of THIS farm (404 for a foreign or unknown code).
   */
  async getLatestTelemetry(farmId: string, code: string, limit: number = 10) {
    const device: any = await this.prisma.device.findFirst({
      where: { code, farmId },
      include: { animal: true },
    });
    if (!device) throw new NotFoundException('Устройство не найдено');

    const packets = await this.prisma.telemetry.findMany({
      where: { deviceId: device.deviceId },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });

    const isLive = device.lastHeartbeatAt
      ? Date.now() - new Date(device.lastHeartbeatAt).getTime() < 15000
      : false;

    return {
      success: true,
      code: device.code,
      deviceId: device.deviceId,
      online: isLive,
      lastHeartbeatAt: device.lastHeartbeatAt,
      signalRssi: device.signal ?? null,
      animal: device.animal
        ? {
            id: device.animal.id,
            name: device.animal.name,
            tag: device.animal.tagNumber,
            lastHeartRate: device.animal.lastHeartRate,
            lastHeartRateAt: device.animal.lastHeartRateAt,
            lastLatitude: device.animal.lastLatitude,
            lastLongitude: device.animal.lastLongitude,
          }
        : null,
      totalRecentPackets: packets.length,
      packets: packets.map((p) => ({
        time: p.createdAt,
        heartRate: p.heartRate,
        latitude: p.latitude,
        longitude: p.longitude,
        satellites: p.satellites,
        accuracy: p.accuracy,
        signal: p.signal,
      })),
    };
  }
}
