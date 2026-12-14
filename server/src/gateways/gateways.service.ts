import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { generateGatewayKey } from './gateway-auth';
import { CreateGatewayDto, UpdateGatewayDto } from './dto/gateway.dto';
import { EnvGet, fromProcessEnv, gatewayOfflineAfterSec } from '../devices/intervals';

/** Explicit projection: the key hash is never selected. */
const GATEWAY_SELECT = {
  id: true, name: true, keyPrefix: true, lat: true, lng: true, minIntervalSec: true,
  revokedAt: true, keyRotatedAt: true, createdAt: true, updatedAt: true,
  lastHeartbeatAt: true, firmwareVersion: true, backhaul: true, backhaulRssi: true, queueDepth: true, uptimeSec: true,
  heard: true, unknownHeard: true,
} as const;

/** A code the base heard but does not know stays visible this long (and at most this many codes). */
export const UNKNOWN_HEARD_MAX = 50;
export const HEARD_MAX = 100;
export const unknownHeardTtlSec = (get: EnvGet = fromProcessEnv): number => {
  const n = Number(get('GATEWAY_UNKNOWN_HEARD_TTL_SEC'));
  return Number.isInteger(n) && n > 0 ? n : 3600;
};
/** A heard collar is listed this long after the base last heard it. */
export const HEARD_TTL_SEC = 24 * 3600;

export interface GatewayDto {
  id: string;
  name: string;
  /** First 8 characters of the key, to tell keys apart in the UI. Not a secret. */
  keyPrefix: string;
  status: 'ACTIVE' | 'REVOKED';
  lat: number | null;
  lng: number | null;
  minIntervalSec: number;
  revokedAt: string | null;
  keyRotatedAt: string | null;
  createdAt: string;
  /** Computed from the last heartbeat: ONLINE / OFFLINE (no heartbeat for 3 x 30 s) / NEVER_SEEN. `status` stays the key lifecycle. */
  linkStatus: 'ONLINE' | 'OFFLINE' | 'NEVER_SEEN';
  lastHeartbeatAt: string | null;
  firmwareVersion: string | null;
  backhaul: 'CELL' | 'WIFI' | 'ETHERNET' | 'UNKNOWN' | null;
  backhaulRssi: number | null;
  queueDepth: number | null;
  uptimeSec: number | null;
  /** Collars of THIS farm the base heard (a code of any other farm is never listed or resolved). */
  collarsHeard: Array<{ deviceId: string; code: string; animalName: string | null; rssi: number | null; snr: number | null; lastHeardAt: string }>;
  /** Codes only, capped and expiring: the farm learns nothing about whose they are (even when another farm claimed one). */
  unknownHeard: Array<{ code: string; lastHeardAt: string }>;
}

export type DeviceNames = Map<string, { deviceId: string; animalName: string | null }>;

const iso = (d: any) => (d ? new Date(d).toISOString() : null);

export function toGatewayDto(g: any, now: number = Date.now(), names: DeviceNames = new Map(), get: EnvGet = fromProcessEnv): GatewayDto {
  const last: Date | null = g.lastHeartbeatAt ? new Date(g.lastHeartbeatAt) : null;
  const linkStatus = !last ? 'NEVER_SEEN' : now - last.getTime() > gatewayOfflineAfterSec(get) * 1000 ? 'OFFLINE' : 'ONLINE';
  const heardRows: any[] = Array.isArray(g.heard) ? g.heard : [];
  const unknownRows: any[] = Array.isArray(g.unknownHeard) ? g.unknownHeard : [];
  const unknownCut = now - unknownHeardTtlSec(get) * 1000;
  return {
    id: g.id,
    name: g.name,
    keyPrefix: g.keyPrefix,
    status: g.revokedAt ? 'REVOKED' : 'ACTIVE',
    lat: g.lat ?? null,
    lng: g.lng ?? null,
    minIntervalSec: g.minIntervalSec ?? 60,
    revokedAt: iso(g.revokedAt),
    keyRotatedAt: iso(g.keyRotatedAt),
    createdAt: iso(g.createdAt) as string,
    linkStatus,
    lastHeartbeatAt: iso(last),
    firmwareVersion: g.firmwareVersion ?? null,
    backhaul: g.backhaul ?? null,
    backhaulRssi: g.backhaulRssi ?? null,
    queueDepth: g.queueDepth ?? null,
    uptimeSec: g.uptimeSec ?? null,
    collarsHeard: heardRows
      .filter((h) => names.has(h.code) && new Date(h.lastHeardAt).getTime() > now - HEARD_TTL_SEC * 1000)
      .map((h) => ({ ...names.get(h.code)!, code: h.code, rssi: h.rssi ?? null, snr: h.snr ?? null, lastHeardAt: new Date(h.lastHeardAt).toISOString() })),
    unknownHeard: unknownRows
      .filter((u) => new Date(u.lastHeardAt).getTime() > unknownCut)
      .slice(0, UNKNOWN_HEARD_MAX)
      .map((u) => ({ code: u.code, lastHeardAt: new Date(u.lastHeardAt).toISOString() })),
  };
}

@Injectable()
export class GatewaysService {
  constructor(private readonly prisma: PrismaService) {}

  private async findOwned(farmId: string, id: string) {
    const g = await this.prisma.gateway.findFirst({ where: { id, farmId }, select: GATEWAY_SELECT });
    if (!g) throw new NotFoundException('База не найдена');
    return g;
  }

  /** code -> collar, for the codes the bases heard, of THIS farm only (nothing is looked up across farms). */
  private async namesFor(farmId: string, rows: any[]): Promise<DeviceNames> {
    const codes = [...new Set(rows.flatMap((g) => (Array.isArray(g.heard) ? g.heard.map((h: any) => h.code) : [])))] as string[];
    const out: DeviceNames = new Map();
    if (!codes.length) return out;
    const devices: any[] = await this.prisma.device.findMany({
      where: { farmId, code: { in: codes } },
      select: { deviceId: true, code: true, animal: { select: { name: true } } },
    });
    for (const d of devices) out.set(d.code, { deviceId: d.deviceId, animalName: d.animal?.name ?? null });
    return out;
  }

  async list(farmId: string): Promise<GatewayDto[]> {
    const rows = await this.prisma.gateway.findMany({ where: { farmId }, select: GATEWAY_SELECT, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }] });
    const names = await this.namesFor(farmId, rows);
    const now = Date.now();
    return rows.map((g) => toGatewayDto(g, now, names));
  }

  async get(farmId: string, id: string): Promise<GatewayDto> {
    const g = await this.findOwned(farmId, id);
    return toGatewayDto(g, Date.now(), await this.namesFor(farmId, [g]));
  }

  /** The key is returned here and in rotate(), never again. */
  async create(farmId: string, dto: CreateGatewayDto): Promise<{ gateway: GatewayDto; key: string }> {
    const { key, keyHash, keyPrefix } = generateGatewayKey();
    const row = await this.prisma.gateway.create({
      data: { farmId, name: dto.name.trim(), keyHash, keyPrefix, lat: dto.lat ?? null, lng: dto.lng ?? null },
      select: GATEWAY_SELECT,
    });
    return { gateway: toGatewayDto(row), key };
  }

  async update(farmId: string, id: string, dto: UpdateGatewayDto): Promise<GatewayDto> {
    await this.findOwned(farmId, id);
    const row = await this.prisma.gateway.update({
      where: { id },
      data: {
        ...(dto.name !== undefined && { name: dto.name.trim() }),
        ...(dto.lat !== undefined && { lat: dto.lat }),
        ...(dto.lng !== undefined && { lng: dto.lng }),
        ...(dto.minIntervalSec !== undefined && { minIntervalSec: dto.minIntervalSec }),
      },
      select: GATEWAY_SELECT,
    });
    return toGatewayDto(row, Date.now(), await this.namesFor(farmId, [row]));
  }

  /** New key; the old one stops working at once. A revoked gateway cannot be rotated. */
  async rotateKey(farmId: string, id: string): Promise<{ gateway: GatewayDto; key: string }> {
    const g = await this.findOwned(farmId, id);
    if (g.revokedAt) throw new NotFoundException('База отозвана');
    const { key, keyHash, keyPrefix } = generateGatewayKey();
    const row = await this.prisma.gateway.update({ where: { id }, data: { keyHash, keyPrefix, keyRotatedAt: new Date() }, select: GATEWAY_SELECT });
    return { gateway: toGatewayDto(row), key };
  }

  /** Revocation: the row stays (telemetry history), the key stops working. Idempotent. */
  async revoke(farmId: string, id: string): Promise<void> {
    const g = await this.findOwned(farmId, id);
    if (g.revokedAt) return;
    await this.prisma.gateway.update({ where: { id }, data: { revokedAt: new Date() } });
  }
}
