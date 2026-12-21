import {
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RegisterDeviceDto, UpdateDeviceDto, TestSignalDto, CreateCommandDto } from './dto/device.dto';
import { DeviceCommandsService, LORA_COMMAND_MIN_TTL_SEC, LORA_COMMAND_SET_POLL, toCommandView } from './device-commands.service';
import { fromProcessEnv, loraConfirmedCadenceSec, loraFloor, testCommandTtlSec, transportIntervals } from './intervals';
import { generateDeviceSecret, hashDeviceSecret } from './device-secret';
import { DeviceStatus } from '@prisma/client';
import { ConnState, computeConnState, deviceThresholdMs } from './connectivity';
import { controlModeExpiresAt } from './control-mode';
import { loadAppConfig } from '../config/config';
import { resolveCollarAlerts, resolveProtectionWeakAlerts } from '../alerts/alerts.service';

export function controlModeTtlMs(env: Record<string, string | undefined> = process.env): number {
  return loadAppConfig(env).controlModeTtlMin * 60_000;
}
import { CfgRejection, loadRejections } from '../collar-config/config-rejection';
import { isValidBatteryMv } from '../telemetry/battery-range';
import { PROTECTION_RESET, protectionOf } from './protection';
import { CollarConfigService } from '../collar-config/collar-config.service';
import type { CollarControlMode, PositionSource } from '@qamqor/shared';

const TEST_COMMANDS = ['TEST_SOUND', 'TEST_SPEAKER', 'TEST_BUZZER', 'TEST_VIBRATION'];

/** Explicit projection: secrets and hashes are never selected. */
export const COLLAR_SELECT = {
  deviceId: true,
  code: true,
  farmId: true,
  status: true,
  signal: true,
  firmwareVersion: true,
  lastHeartbeatAt: true,
  isSimulated: true,
  controlMode: true,
  controlModeSince: true,
  controlActivityAt: true,
  autonomousSignals: true,
  lastIssuedIntervalSec: true,
  pollSecOverride: true,
  lastTransport: true,
  lastBatteryMv: true,
  batteryMeasuredAt: true,
  batterySource: true,
  protectionWeakSince: true,
  protectionStateAt: true,
  cfgVersion: true,
  cfgBlobHash: true,
  cfgAckVersion: true,
  cfgAckAt: true,
  cfgValidUntil: true,
  // The fence itself: the confirmation compares what the collar acknowledged with what would be issued NOW (read only, never written here).
  animal: { select: { id: true, name: true, species: true, activeGeofenceId: true, activeGeofence: { select: { id: true, revision: true, polygonJson: true } } } },
} as const;

export type { ConnState } from './connectivity';

export interface CollarDto {
  deviceId: string;
  /** 8-digit device code, or null for legacy and simulated collars. */
  code: string | null;
  status: ConnState;
  animalId: string | null;
  animalName: string | null;
  signalRssi: number | null;
  firmwareVersion: string | null;
  lastSeenAt: string | null;
  /** Simulated (demo) collar: `Device.isSimulated`. */
  isDemo: boolean;
  /** AUTO (default), GPS_MANUAL (position dragged by the operator) or MANUAL (no automatic signals). */
  controlMode: CollarControlMode;
  /** MANUAL while the position is the operator's point (GPS_MANUAL), otherwise GPS. */
  positionSource: PositionSource;
  /** When the current MANUAL / GPS_MANUAL mode was entered (null in AUTO). */
  controlModeSince: string | null;
  /** When it lapses back to AUTO without operator activity (null in AUTO): for a persistent badge. */
  controlModeExpiresAt: string | null;
  /** hardware-v1 (branch hardware-v1): is the collar carrying the current fence? */
  geofenceSync: GeofenceSyncDto;
  /** Autonomous collar signals opted in for this collar (default false = shadow mode). */
  autonomousSignals: boolean;
  /** Link the collar last reported over (explicit, never guessed from the id). Null = never heard. */
  transport: TransportKind | null;
  /** Last interval issued to the collar, seconds. Null = unknown (clients fall back to their default). */
  expectedIntervalSec: number | null;
  /** Additive. Last cell voltage the collar reported, millivolts. Null = never reported (never computed from a percentage). */
  batteryMv: number | null;
  /**
   * Additive. The last measured cell voltage with the time of the SAMPLE (not of the heartbeat) and the link it came over. null = no
   * measurement (never reported, flag COLLAR_BATTERY_ENABLED off, or a value outside 2500..4500). `percent` is always null: no calibrated
   * discharge curve exists, a charge level is never computed from the voltage.
   */
  battery: CollarBatteryDto | null;
  /**
   * Additive. true = the collar's last LIVE report (not older than the freshness window, see protection.ts) says it cannot track the fence
   * closely (e.g. its daily GPS budget is spent); false = a fresh report says it can; null = unknown (never reported, or the report is stale).
   * `protectionWeakSince` is the time of the first live sample of the current weak run, non-null only while protectionWeak is true.
   */
  protectionWeak: boolean | null;
  protectionWeakSince: string | null;
}

export interface CollarBatteryDto {
  mv: number;
  measuredAt: string;
  source: TransportKind;
  percent: null;
}

function batteryOf(d: any): CollarBatteryDto | null {
  if (process.env.COLLAR_BATTERY_ENABLED !== 'true') return null;
  const mv = d.lastBatteryMv;
  const at = d.batteryMeasuredAt ? new Date(d.batteryMeasuredAt) : null;
  const src = d.batterySource;
  if (!isValidBatteryMv(mv) || !at || Number.isNaN(at.getTime()) || (src !== 'WIFI' && src !== 'LORA' && src !== 'CELL')) return null;
  return { mv, measuredAt: at.toISOString(), source: src, percent: null };
}

export type TransportKind = 'WIFI' | 'LORA' | 'CELL';

/** Additive link fields shared by the Collar and Animal DTOs. */
export function linkFieldsOf(d: { lastTransport?: string | null; lastIssuedIntervalSec?: number | null; pollSecOverride?: number | null } | null | undefined): {
  transport: TransportKind | null;
  expectedIntervalSec: number | null;
} {
  const t = d?.lastTransport;
  const i = d?.lastIssuedIntervalSec;
  // A LoRa collar never receives the HTTP nextInterval: what the site may expect from it is its confirmed cadence.
  if (t === 'LORA') return { transport: 'LORA', expectedIntervalSec: loraConfirmedCadenceSec(d, transportIntervals(fromProcessEnv)) };
  return {
    transport: t === 'WIFI' || t === 'CELL' ? t : null,
    expectedIntervalSec: typeof i === 'number' && i > 0 ? i : null,
  };
}

export interface GeofenceSyncDto {
  /** NO_FENCE (animal has no fence) | NOT_PREPARED (no config built yet) | PENDING (collar reported another version) | SYNCED. */
  state: 'NO_FENCE' | 'NOT_PREPARED' | 'PENDING' | 'SYNCED';
  /** Version the server currently holds for the collar (uint32), null = never built. */
  configVersion: number | null;
  /** Version the collar last reported as applied, null = never reported. */
  appliedVersion: number | null;
  appliedAt: string | null;
  /**
   * Additive. Only without a fence: PENDING = the fence was removed, the collar has not confirmed it yet (it may still hold the old
   * one); CONFIRMED = the collar confirmed the removal (no fence on it); null = nothing to remove (never had a config, or a fence is set).
   */
  removal: 'PENDING' | 'CONFIRMED' | null;
  /**
   * Additive (lora-safety). The collar REFUSED the version the server issues now (CONFIG_ACK status 1..4) and has not confirmed it since:
   * its previous fence (or, for a removal, the old one) may still be active. `reason`: CRC | LENGTH | GEOMETRY | VERSION. null = no
   * refusal of the current version (a newer version or a confirmation clears it).
   */
  rejection: CfgRejection | null;
  /**
   * Additive. true = a collar that never came through a base (lastTransport is not LORA) and never confirmed a config: it stores no
   * polygon, the server checks its zone, so no confirmation is awaited and `state` is NOT_PREPARED instead of a PENDING that never
   * ends (the base heartbeat issues a version to every collar of the farm; it is still delivered once a base hears the collar,
   * and the state becomes PENDING / SYNCED then). Always present; false for every other collar.
   */
  serverOnly: boolean;
  /**
   * Additive. Why `state` is PENDING while a version is known: NEW_VERSION (the collar acknowledged an older version than the issued one),
   * CONFIG_CHANGED (the shape or policy assigned now differs from the one the issued version carries: a new version follows at the next
   * contact, an ACK with the old number does not confirm it), NOT_BUILDABLE (the assigned boundary cannot be turned into a collar
   * config), EXPIRED (the acknowledged config is past its validity). null when state is not PENDING for a fence.
   */
  pendingReason: 'NEW_VERSION' | 'CONFIG_CHANGED' | 'NOT_BUILDABLE' | 'EXPIRED' | null;
  /** Additive. When the issued config stops being valid on the collar (ISO), null = unknown or a clear. */
  validUntil: string | null;
}

/** What the server would issue for the collar right now (CollarConfigService.plan); a lighter shape is enough for the comparison. */
export interface IssuedPlanView {
  hasFence: boolean;
  blobHash: string | null;
}

/** The plan is pure (no database): one shared instance is enough for read-side comparisons. */
const planner = new CollarConfigService(null as any, { get: (k: string, def?: string) => process.env[k] ?? def } as any);

let planErrorLogged = false;

/** undefined = no usable comparison (no polygon in the projection, or the planner threw): geofenceSyncOf then never answers SYNCED. */
function planOf(d: any): IssuedPlanView | undefined {
  if (!d?.animal?.activeGeofence?.polygonJson) return undefined;
  try {
    return planner.plan(d);
  } catch (e) {
    if (!planErrorLogged) {
      planErrorLogged = true;
      // Once, error class and message only: no ids, names or coordinates.
      new Logger('DevicesService').warn(`geofenceSync: plan comparison failed (${(e as Error)?.name ?? 'Error'}: ${String((e as Error)?.message ?? '').slice(0, 120)}); answering PENDING`);
    }
    return undefined;
  }
}

export function geofenceSyncOf(d: any, rejection: CfgRejection | null = null, plan?: IssuedPlanView, nowMs: number = Date.now()): GeofenceSyncDto {
  const version = d.cfgVersion === null || d.cfgVersion === undefined ? null : Number(d.cfgVersion);
  const applied = d.cfgAckVersion === null || d.cfgAckVersion === undefined ? null : Number(d.cfgAckVersion);
  const hasFence = !!d.animal?.activeGeofenceId;
  const cleared = d.cfgBlobHash === 'CLEARED' && (version ?? 0) > 0; // CFG_CLEARED_HASH (kept literal: this file does not import the config service)
  const serverOnly = hasFence && version !== null && applied === null && d.lastTransport !== 'LORA';
  // A cleared config is never "the fence": a new fence over it waits for its own version (the old ack must not count as delivered).
  const untilSec = d.cfgValidUntil === null || d.cfgValidUntil === undefined ? null : Number(d.cfgValidUntil);
  // "Confirmed" = the collar acknowledged the version AND that version carries exactly what the server would issue now AND it is still valid.
  // The version number alone proves nothing: a new shape becomes a new version only at the next contact of the collar.
  let pendingReason: GeofenceSyncDto['pendingReason'] = null;
  if (hasFence && version !== null && !serverOnly) {
    if (applied !== version || cleared) pendingReason = 'NEW_VERSION';
    else if (!plan || !plan.hasFence) pendingReason = 'NOT_BUILDABLE'; // no usable comparison is never a confirmation
    else if (plan.blobHash !== (d.cfgBlobHash ?? null)) pendingReason = 'CONFIG_CHANGED';
    else if (untilSec !== null && untilSec * 1000 <= nowMs) pendingReason = 'EXPIRED';
  }
  const state = !hasFence ? 'NO_FENCE' : version === null || serverOnly ? 'NOT_PREPARED' : pendingReason === null ? 'SYNCED' : 'PENDING';
  // Without a fence: a config was built (version > 0), so the collar may still hold a polygon until it confirms the clear version.
  // Only a collar behind a base stores a polygon (lastTransport stays null for a Wi-Fi one), so any other that never confirmed a config has nothing to remove.
  const nothingStored = version === null || version <= 0 || (d.lastTransport !== 'LORA' && applied === null);
  const removal = hasFence || nothingStored ? null : cleared && applied === version ? 'CONFIRMED' : 'PENDING';
  return { state, configVersion: version, appliedVersion: applied, appliedAt: d.cfgAckAt ? new Date(d.cfgAckAt).toISOString() : null, removal, rejection, serverOnly, pendingReason, validUntil: !cleared && untilSec !== null ? new Date(untilSec * 1000).toISOString() : null };
}

export function positionSourceOf(controlMode: string | null | undefined): PositionSource {
  return controlMode === 'GPS_MANUAL' ? 'MANUAL' : 'GPS';
}

export function toCollarDto(d: any, rejection: CfgRejection | null = null): CollarDto {
  const last: Date | null = d.lastHeartbeatAt ?? null;
  return {
    deviceId: d.deviceId,
    code: d.code ?? null,
    // Derived from the last ping on every read; the stored Device.status is not trusted.
    status: computeConnState({ hasAnimal: !!d.animal, lastSeenAt: last }, Date.now(), deviceThresholdMs(d)),
    animalId: d.animal?.id ?? null,
    animalName: d.animal?.name ?? null,
    signalRssi: d.signal ?? null,
    firmwareVersion: d.firmwareVersion ?? null,
    lastSeenAt: last ? last.toISOString() : null,
    isDemo: d.isSimulated ?? false,
    controlMode: d.controlMode ?? 'AUTO',
    positionSource: positionSourceOf(d.controlMode),
    controlModeSince: d.controlMode && d.controlMode !== 'AUTO' && d.controlModeSince ? new Date(d.controlModeSince).toISOString() : null,
    controlModeExpiresAt: controlModeExpiresAt(d, controlModeTtlMs())?.toISOString() ?? null,
    geofenceSync: geofenceSyncOf(d, rejection, planOf(d)),
    autonomousSignals: d.autonomousSignals === true,
    ...linkFieldsOf(d),
    batteryMv: typeof d.lastBatteryMv === 'number' && Number.isFinite(d.lastBatteryMv) ? d.lastBatteryMv : null,
    battery: batteryOf(d),
    ...protectionOf(d),
  };
}

@Injectable()
export class DevicesService {
  private readonly commands: DeviceCommandsService;

  constructor(private readonly prisma: PrismaService) {
    this.commands = new DeviceCommandsService(prisma);
  }

  private async findOwned(farmId: string, deviceId: string) {
    const device = await this.prisma.device.findFirst({ where: { deviceId, farmId } });
    if (!device) throw new NotFoundException(`Устройство "${deviceId}" не найдено`);
    return device;
  }

  async listDevices(userId: string, farmId: string) {
    const rows = await this.prisma.device.findMany({
      where: { farmId },
      select: COLLAR_SELECT,
      orderBy: { deviceId: 'asc' },
      take: 2000, // safe hard cap
    });
    const rejected = await loadRejections(this.prisma, rows);
    return rows.map((r: any) => toCollarDto(r, rejected.get(r.deviceId) ?? null));
  }

  async getDeviceById(userId: string, farmId: string, deviceId: string) {
    const device = await this.prisma.device.findFirst({
      where: { deviceId, farmId },
      select: COLLAR_SELECT,
    });
    if (!device) throw new NotFoundException(`Устройство "${deviceId}" не найдено`);
    return toCollarDto(device, (await loadRejections(this.prisma, [device])).get(device.deviceId) ?? null);
  }

  async registerDevice(userId: string, farmId: string, dto: RegisterDeviceDto) {
    if (!dto.code && !dto.deviceId) throw new BadRequestException('Укажите 8-значный код устройства (code)');
    // The 8-digit code is the identity; the public id is derived from it. `deviceId` alone is the legacy path.
    const code = dto.code ?? null;
    const deviceId = code ? `QAM-${code}` : dto.deviceId!.trim();
    // Same answer whichever farm owns the code or id: do not reveal ownership.
    const existing = await this.prisma.device.findFirst({
      where: { OR: [{ deviceId }, ...(code ? [{ code }] : [])] },
      select: { id: true, farmId: true, code: true },
    });
    // An unclaimed device (created by its first ping) is attached to this farm, history kept.
    const claimable = !!(existing && code && existing.farmId === null && existing.code === code);
    if (existing && !claimable) throw new ConflictException('Устройство с таким кодом уже зарегистрировано');

    if (dto.animalId) {
      const animal = await this.prisma.animal.findFirst({ where: { id: dto.animalId, farmId } });
      if (!animal) throw new NotFoundException('Животное не найдено');
      // A newly registered collar is real; demo animals take only simulated collars.
      if (animal.isDemo) throw new ConflictException('Демо и реальные данные не смешиваются: демо-животному нельзя привязать реальный ошейник');
      const taken = await this.prisma.device.findFirst({
        where: { animalId: dto.animalId, ...(existing ? { NOT: { id: existing.id } } : {}) },
        select: { id: true },
      });
      if (taken) throw new ConflictException('У животного уже есть ошейник');
    }

    const deviceSecret = generateDeviceSecret();
    let created: any;
    try {
      if (claimable) {
        const r = await this.prisma.device.updateMany({
          where: { id: existing!.id, farmId: null },
          data: { farmId, animalId: dto.animalId },
        });
        if (r.count !== 1) throw new ConflictException('Устройство с таким кодом уже зарегистрировано');
        created = await this.prisma.device.findFirst({ where: { id: existing!.id }, select: COLLAR_SELECT });
      } else created = await this.prisma.device.create({
        data: {
          deviceId,
          code,
          secretHash: hashDeviceSecret(deviceSecret),
          farmId,
          status: DeviceStatus.INACTIVE,
          animalId: dto.animalId,
        },
        select: COLLAR_SELECT,
      });
    } catch (e: any) {
      if (e?.code === 'P2002') {
        const msg = JSON.stringify(e?.meta?.target ?? '');
        throw new ConflictException(msg.includes('animalId') ? 'У животного уже есть ошейник' : 'Устройство с таким кодом уже зарегистрировано');
      }
      throw e;
    }
    // A claimed collar needs no secret: the 8-digit code is its identity. The (legacy) secret is
    // returned only for the deviceId-only path, once; only its hash is stored.
    return code ? { collar: toCollarDto(created) } : { collar: toCollarDto(created), deviceSecret };
  }

  async updateDevice(userId: string, farmId: string, deviceId: string, dto: UpdateDeviceDto) {
    const device = await this.findOwned(farmId, deviceId);

    if (dto.animalId) {
      const animal = await this.prisma.animal.findFirst({ where: { id: dto.animalId, farmId } });
      if (!animal) throw new NotFoundException('Животное не найдено');
      if (!!animal.isDemo !== !!device.isSimulated) {
        throw new ConflictException('Демо и реальные данные не смешиваются: ошейник и животное должны быть оба демо или оба реальные');
      }
      const taken = await this.prisma.device.findFirst({
        where: { animalId: dto.animalId, NOT: { id: device.id } },
      });
      if (taken) throw new ConflictException('У животного уже есть ошейник');
    }

    // Unbinding or swapping the animal: the open offline / GPS alerts of the old animal no longer apply (same as unassignCollar).
    const oldAnimalId: string | null = (device as any).animalId ?? null;
    const releasing = dto.animalId !== undefined && oldAnimalId && dto.animalId !== oldAnimalId;
    const updated = await this.prisma.$transaction(async (tx: any) => {
      const row = await tx.device.update({
        where: { id: device.id },
        data: {
          ...(dto.animalId !== undefined && { animalId: dto.animalId }),
          ...(releasing && PROTECTION_RESET),
        },
        select: COLLAR_SELECT,
      });
      if (releasing) await resolveCollarAlerts(tx, oldAnimalId!);
      return row;
    });
    return toCollarDto(updated, (await loadRejections(this.prisma, [updated])).get((updated as any).deviceId) ?? null);
  }

  /** Explicit opt-in to autonomous signals (default off). The config version follows by itself (policyFlags change the blob). */
  async setAutonomousSignals(farmId: string, deviceId: string, enabled: boolean) {
    const device = await this.findOwned(farmId, deviceId);
    const updated = await this.prisma.device.update({
      where: { id: device.id },
      data: { autonomousSignals: enabled },
      select: COLLAR_SELECT,
    });
    return toCollarDto(updated, (await loadRejections(this.prisma, [updated])).get((updated as any).deviceId) ?? null);
  }

  async deleteDevice(userId: string, farmId: string, deviceId: string) {
    const device = await this.findOwned(farmId, deviceId);
    // Alerts keep their row (deviceId is set to null on delete): an open PROTECTION_WEAK of a deleted collar must not stay open for ever.
    await this.prisma.$transaction(async (tx: any) => {
      await resolveProtectionWeakAlerts(tx, [{ farmId, deviceId: device.deviceId }]);
      await tx.device.delete({ where: { id: device.id } });
    });
  }

  /**
   * Operator test of the collar's speaker / buzzer / vibration. Wi-Fi: unchanged (the collar gets it in the reply of
   * its next ping). LoRa: lora-protocol v1 has no radio command for it, so it is refused with 409 LORA_TEST_NOT_SUPPORTED
   * instead of a command that can never be delivered.
   */
  async queueTestSignal(userId: string, farmId: string, deviceId: string, dto: TestSignalDto) {
    const device = await this.findOwned(farmId, deviceId);
    if ((device as any).lastTransport === 'LORA') {
      throw new ConflictException({
        statusCode: 409,
        code: 'LORA_TEST_NOT_SUPPORTED',
        message: 'Этот ошейник на связи через LoRa: тест звука и вибрации по радио не поддерживается',
      });
    }
    let commandStr: string;
    if (dto.signal === 'BUZZER') commandStr = 'TEST_BUZZER';
    else if (dto.signal === 'SPEAKER') commandStr = 'TEST_SPEAKER';
    else if (dto.signal === 'VIBRATION') commandStr = 'TEST_VIBRATION';
    else commandStr = 'TEST_SOUND';

    // At most 2 test commands wait for the collar at a time; older stale ones are not delivered (see telemetry) and expire.
    const waiting = await this.prisma.deviceCommand.count({
      where: {
        deviceId: device.deviceId,
        status: 'PENDING',
        command: { in: TEST_COMMANDS },
        createdAt: { gte: new Date(Date.now() - testCommandTtlSec(device) * 1000) }, // stale ones expire in telemetry and do not block
      },
    });
    if (waiting >= 2) {
      throw new ConflictException({ statusCode: 409, code: 'TEST_SIGNAL_BUSY', message: 'Тест уже ожидает ошейник, дождитесь его выполнения' });
    }

    // An operator command in a manual mode counts as activity (keeps the mode from lapsing).
    if (device.controlMode && device.controlMode !== 'AUTO') {
      await this.prisma.device.update({ where: { id: device.id }, data: { controlActivityAt: new Date() } });
    }
    const command = await this.prisma.deviceCommand.create({
      data: {
        deviceId: device.deviceId,
        command: commandStr,
        status: 'PENDING',
        payload: { requestedBy: userId },
      },
    });
    return {
      commandId: command.id,
      state: 'QUEUED' as const,
      transport: 'WIFI' as const,
      expectedDeliveryBy: this.expectedDeliveryBy(device, 0),
      ttlSec: testCommandTtlSec(device), // the same value after which telemetry expires an undelivered test command
    };
  }

  /** "Roughly by": last contact + the interval the collar was told + the base's heartbeat (LoRa only). */
  private expectedDeliveryBy(device: any, heartbeatSec: number, now: number = Date.now()): string | null {
    const ti = transportIntervals(fromProcessEnv);
    const interval = device.lastTransport === 'LORA' ? loraConfirmedCadenceSec(device, ti) : device.lastIssuedIntervalSec ?? 300;
    const last = device.lastHeartbeatAt ? new Date(device.lastHeartbeatAt).getTime() : null;
    if (last === null) return null;
    let t = last + (interval + heartbeatSec) * 1000;
    if (t < now) t = now + (interval + heartbeatSec) * 1000; // the collar is overdue: count from now
    return new Date(t).toISOString();
  }

  /** POST /devices/:id/commands: a radio command for a LoRa collar (SET_POLL_SECONDS). */
  async queueCommand(userId: string, farmId: string, deviceId: string, dto: CreateCommandDto) {
    const device: any = await this.findOwned(farmId, deviceId);
    if (device.lastTransport !== 'LORA') {
      throw new ConflictException({ statusCode: 409, code: 'COMMAND_REQUIRES_LORA', message: 'Радиокоманды доступны только ошейнику на связи через LoRa' });
    }
    const gw: any = device.lastGatewayId
      ? await this.prisma.gateway.findUnique({ where: { id: device.lastGatewayId }, select: { minIntervalSec: true } })
      : null;
    const floor = loraFloor(gw?.minIntervalSec);
    if (dto.seconds < floor) {
      throw new BadRequestException({ statusCode: 400, code: 'POLL_BELOW_MINIMUM', message: `Интервал опроса по LoRa не меньше ${floor} с`, minSeconds: floor });
    }
    const ti = transportIntervals(fromProcessEnv);
    // 3 x the cadence the collar is known to keep (the HTTP nextInterval never reaches it over the radio).
    const ttlSec = Math.max(LORA_COMMAND_MIN_TTL_SEC, 3 * loraConfirmedCadenceSec(device, ti));
    const now = new Date();
    const row = await this.commands.createLora(device, LORA_COMMAND_SET_POLL, dto.seconds, ttlSec, userId, now);
    return {
      commandId: row.id,
      state: 'QUEUED' as const,
      transport: 'LORA' as const,
      seq: Number(row.seq),
      expectedDeliveryBy: this.expectedDeliveryBy(device, ti.heartbeat, now.getTime()),
      ttlSec,
    };
  }

  /** GET /devices/:id/commands/:commandId (404 for a command of another device or farm). */
  async getCommand(farmId: string, deviceId: string, commandId: string) {
    const device = await this.findOwned(farmId, deviceId);
    await this.commands.expireDue(new Date(), device.deviceId);
    const row = await this.prisma.deviceCommand.findFirst({ where: { id: commandId, deviceId: device.deviceId } });
    if (!row) throw new NotFoundException('Команда не найдена');
    return toCommandView(row);
  }
}
