import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { generateGatewayKey } from './gateway-auth';
import { CreateGatewayDto, UpdateGatewayDto } from './dto/gateway.dto';

/** Explicit projection: the key hash is never selected. */
const GATEWAY_SELECT = {
  id: true, name: true, keyPrefix: true, lat: true, lng: true, minIntervalSec: true,
  revokedAt: true, keyRotatedAt: true, createdAt: true, updatedAt: true,
} as const;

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
}

const iso = (d: any) => (d ? new Date(d).toISOString() : null);

export function toGatewayDto(g: any): GatewayDto {
  return {
    id: g.id,
    name: g.name,
    keyPrefix: g.keyPrefix,
    status: g.revokedAt ? 'REVOKED' : 'ACTIVE',
    lat: g.lat ?? null,
    lng: g.lng ?? null,
    minIntervalSec: g.minIntervalSec ?? 30,
    revokedAt: iso(g.revokedAt),
    keyRotatedAt: iso(g.keyRotatedAt),
    createdAt: iso(g.createdAt) as string,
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

  async list(farmId: string): Promise<GatewayDto[]> {
    const rows = await this.prisma.gateway.findMany({ where: { farmId }, select: GATEWAY_SELECT, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }] });
    return rows.map(toGatewayDto);
  }

  async get(farmId: string, id: string): Promise<GatewayDto> {
    return toGatewayDto(await this.findOwned(farmId, id));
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
    return toGatewayDto(row);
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
