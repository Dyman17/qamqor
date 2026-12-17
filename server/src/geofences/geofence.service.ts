import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { assertSameFarm } from '../farms/same-farm';
import { PrismaService } from '../prisma/prisma.service';
import { GeofenceStatus } from '@qamqor/shared';
import { exteriorRing, polygonProblem, polygonAreaHa } from './polygon';
import { CreateGeofenceInputDto, UpdateGeofenceInputDto } from './dto/geofence.dto';
import { collarFitOf, CollarFit } from './collar-fit';
import { editTokenOf, requestHashOf } from './edit-token';

/** How long the stored answer of a save is kept for a repeat. */
const OPERATION_KEEP_MS = 7 * 24 * 3600_000;
const OPERATION_REFUSED = 'Идентификатор операции уже использован для другой записи';

export interface PenDto {
  id: string;
  farmId: string;
  name: string;
  color: string;
  polygon: any;
  animalsCount: number;
  areaHa: number;
  isDemo: boolean;
}

/** GET /geofences/:id, POST and PATCH: the pen + its herd + the version to send back + whether the collar can carry the shape. */
export interface PenDetailDto extends PenDto {
  animalIds: string[];
  /** Additive. Opaque version of name, colour, shape and herd. Send it back in PATCH `editToken`; another current state answers 409. */
  editToken: string;
  /** Additive. Does the shape fit the collar (<= 64 points, <= 1 degree, no duplicates on the 1e-7 grid, ...)? Codes as in app/src/fence/geometry.ts. */
  collarFit: CollarFit;
}

export function toPenDto(g: any, animalsCount?: number): PenDto {
  return {
    id: g.id,
    farmId: g.farmId,
    name: g.name,
    color: g.color,
    polygon: g.polygonJson,
    animalsCount: animalsCount ?? g._count?.animals ?? 0,
    areaHa: polygonAreaHa(g.polygonJson),
    isDemo: g.isDemo ?? false,
  };
}

@Injectable()
export class GeofenceService {
  private readonly logger = new Logger(GeofenceService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ==========================================
  // SPATIAL COMPUTATIONS
  // ==========================================

  /**
   * Ray-casting algorithm to determine if a point (lat, lng) is inside a GeoJSON Polygon
   * coordinates: [[[lng, lat], [lng, lat], ...]]
   * Fail-closed: a missing or malformed boundary is NEVER "inside" (callers must treat it as UNKNOWN).
   */
  isPointInPolygon(point: { latitude: number; longitude: number }, polygonGeoJson: any): boolean {
    const ring = exteriorRing(polygonGeoJson);
    if (!ring || ring.length < 4) {
      return false;
    }

    const x = point.longitude;
    const y = point.latitude;
    let inside = false;

    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0];
      const yi = ring[i][1];
      const xj = ring[j][0];
      const yj = ring[j][1];

      const intersect =
        yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
      if (intersect) {
        inside = !inside;
      }
    }

    return inside;
  }

  /**
   * Calculates the minimum distance in meters from a point (latitude, longitude)
   * to the closest segment of a GeoJSON Polygon perimeter.
   * Uses equirectangular Cartesian segment projection algorithm.
   */
  distanceToPolygonEdgeMeters(
    point: { latitude: number; longitude: number },
    polygonGeoJson: any,
  ): number {
    if (!polygonGeoJson) {
      return Infinity;
    }

    let coordinates = polygonGeoJson.coordinates;
    if (polygonGeoJson.geometry?.coordinates) {
      coordinates = polygonGeoJson.geometry.coordinates;
    }

    if (!coordinates || !Array.isArray(coordinates) || coordinates.length === 0) {
      return Infinity;
    }

    const ring = coordinates[0];
    if (!ring || !Array.isArray(ring) || ring.length < 2) {
      return Infinity;
    }

    const R = 6371000; // Mean Earth radius in meters
    const latRad = (point.latitude * Math.PI) / 180;
    const cosLat = Math.cos(latRad);

    const degToRad = Math.PI / 180;
    const toMeterX = degToRad * R * cosLat;
    const toMeterY = degToRad * R;

    let minDistanceSq = Infinity;
    const numPoints = ring.length;

    for (let i = 0; i < numPoints; i++) {
      const p1 = ring[i];
      const p2 = ring[(i + 1) % numPoints];

      if (!p1 || !p2 || (p1[0] === p2[0] && p1[1] === p2[1])) {
        continue;
      }

      // GeoJSON coordinates are [longitude, latitude]
      const x1 = (p1[0] - point.longitude) * toMeterX;
      const y1 = (p1[1] - point.latitude) * toMeterY;
      const x2 = (p2[0] - point.longitude) * toMeterX;
      const y2 = (p2[1] - point.latitude) * toMeterY;

      const dx = x2 - x1;
      const dy = y2 - y1;
      const lenSq = dx * dx + dy * dy;

      let distSq: number;
      if (lenSq === 0) {
        distSq = x1 * x1 + y1 * y1;
      } else {
        const t = Math.max(0, Math.min(1, -(x1 * dx + y1 * dy) / lenSq));
        const projX = x1 + t * dx;
        const projY = y1 + t * dy;
        distSq = projX * projX + projY * projY;
      }

      if (distSq < minDistanceSq) {
        minDistanceSq = distSq;
      }
    }

    if (minDistanceSq === Infinity) {
      return Infinity;
    }

    return Math.sqrt(minDistanceSq);
  }

  /**
   * Evaluates geofence status and 4-zone livestock steering parameters:
   * - Green Zone (>20m inside): safe, all triggers off.
   * - Yellow Zone (5m to 20m inside): warning audio siren (scaled frequency: 800 - 1600 Hz).
   * - Orange Zone (0m to 5m inside): pre-border warning (audio siren 1600 - 2400 Hz + vibration).
   * - Red Zone (0m to 100m outside): active breach (audio 2400 Hz + vibration).
   * - Escape / Anti-Panic (speed > 15 km/h or >100m outside): signals disarmed to prevent stampede distress.
   * - UNKNOWN (fail-closed): no boundary, malformed boundary or unreliable fix (> 35 m). Never GREEN,
   *   never any signal; `reason` says why.
   * The impulse is never produced by the server.
   */
  evaluateLocation(
    point: { latitude: number; longitude: number; accuracy: number; speed?: number },
    polygonGeoJson: any,
  ): {
    status: GeofenceStatus;
    isReliable: boolean;
    distanceMeters: number | null;
    zone: 'GREEN' | 'YELLOW' | 'ORANGE' | 'RED' | 'ESCAPE' | 'UNKNOWN';
    toneFrequencyHz: number;
    reason: null | 'NO_BOUNDARY' | 'INVALID_BOUNDARY' | 'LOW_ACCURACY';
  } {
    // If accuracy is poor (> 35 meters), mark as unreliable to prevent false breach alerts
    const isReliable = point.accuracy <= 35;

    const unknown = (reason: 'NO_BOUNDARY' | 'INVALID_BOUNDARY' | 'LOW_ACCURACY') => ({
      status: GeofenceStatus.UNKNOWN,
      isReliable,
      distanceMeters: null,
      zone: 'UNKNOWN' as const,
      toneFrequencyHz: 0,
      reason,
    });

    if (!polygonGeoJson) return unknown('NO_BOUNDARY');
    if (polygonProblem(polygonGeoJson) !== null) return unknown('INVALID_BOUNDARY');
    if (!isReliable) return unknown('LOW_ACCURACY');

    const inside = this.isPointInPolygon(point, polygonGeoJson);
    const rawDistance = this.distanceToPolygonEdgeMeters(point, polygonGeoJson);
    if (!Number.isFinite(rawDistance)) return unknown('INVALID_BOUNDARY');
    const distanceMeters = Math.round(rawDistance * 10) / 10;

    let zone: 'GREEN' | 'YELLOW' | 'ORANGE' | 'RED' | 'ESCAPE';
    let toneFrequencyHz = 0;

    if (inside) {
      if (distanceMeters > 20) {
        zone = 'GREEN';
        toneFrequencyHz = 0;
      } else if (distanceMeters > 5) {
        zone = 'YELLOW';
        toneFrequencyHz = Math.max(
          800,
          Math.min(1600, 800 + Math.round(((20 - distanceMeters) / 15) * 800)),
        );
      } else {
        zone = 'ORANGE';
        toneFrequencyHz = Math.max(
          1600,
          Math.min(2400, 1600 + Math.round(((5 - distanceMeters) / 5) * 800)),
        );
      }
    } else {
      // Escape condition: speed > 15 km/h or > 100m outside
      if (distanceMeters > 100 || (point.speed !== undefined && point.speed > 15)) {
        zone = 'ESCAPE';
        toneFrequencyHz = 0;
      } else {
        zone = 'RED';
        toneFrequencyHz = 2400;
      }
    }

    return {
      status: inside ? GeofenceStatus.INSIDE : GeofenceStatus.OUTSIDE,
      isReliable,
      distanceMeters,
      zone,
      toneFrequencyHz,
      reason: null,
    };
  }

  // ==========================================
  // CRUD OPERATIONS
  // ==========================================

  async listGeofences(userId: string, farmId: string): Promise<PenDto[]> {
    const geofences = await this.prisma.geofence.findMany({
      where: { farmId },
      include: { _count: { select: { animals: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: 2000, // safe hard cap
    });
    return geofences.map((g) => toPenDto(g));
  }

  async getGeofenceById(userId: string, farmId: string, geofenceId: string): Promise<PenDetailDto> {
    const detail = await this.loadDetail(this.prisma, farmId, geofenceId);
    if (!detail) throw new NotFoundException('Геозона (пастбище) не найдена');
    return detail;
  }

  /** The fence as an editor sees it: PenDto + herd + `editToken` (version) + `collarFit`. Null when it is not in this farm. */
  private async loadDetail(db: any, farmId: string, geofenceId: string): Promise<PenDetailDto | null> {
    const geofence = await db.geofence.findFirst({
      where: { id: geofenceId, farmId },
      include: { animals: { select: { id: true } } },
    });
    if (!geofence) return null;
    const animalIds: string[] = geofence.animals.map((a: any) => a.id);
    return {
      ...toPenDto(geofence, animalIds.length),
      animalIds,
      editToken: editTokenOf({ name: geofence.name, color: geofence.color, polygonJson: geofence.polygonJson, animalIds }),
      collarFit: collarFitOf(geofence.polygonJson),
    };
  }

  async createGeofence(userId: string, farmId: string, dto: CreateGeofenceInputDto) {
    await assertSameFarm(this.prisma, farmId, { animalIds: dto.animalIds });
    const animalIds = dto.animalIds ? [...new Set(dto.animalIds)] : undefined;
    const hash = requestHashOf({ m: 'POST', name: dto.name.trim(), color: dto.color || null, polygon: dto.polygon, animalIds: animalIds ? [...animalIds].sort() : null });

    return this.once(userId, farmId, 'POST', null, dto.operationId, hash, async (tx) => {
      const geofence = await tx.geofence.create({
        data: { farmId, name: dto.name.trim(), color: dto.color || '#10B981', polygonJson: dto.polygon as any },
      });
      if (animalIds && animalIds.length > 0) {
        await this.lockAnimals(tx, farmId, animalIds, null);
        await tx.animal.updateMany({ where: { id: { in: animalIds }, farmId }, data: { activeGeofenceId: geofence.id } });
      }
      return { geofenceId: geofence.id };
    });
  }

  async updateGeofence(
    userId: string,
    farmId: string,
    geofenceId: string,
    dto: UpdateGeofenceInputDto,
  ) {
    const geofence = await this.prisma.geofence.findFirst({
      where: { id: geofenceId, farmId },
    });

    if (!geofence) {
      throw new NotFoundException('Геозона не найдена');
    }
    await assertSameFarm(this.prisma, farmId, { animalIds: dto.animalIds });
    // `animalIds` ABSENT keeps the herd; a list (also an empty one) REPLACES it. null counts as absent.
    const animalIds = dto.animalIds ? [...new Set(dto.animalIds)] : undefined;
    const hash = requestHashOf({
      m: 'PATCH', g: geofenceId, name: dto.name?.trim() ?? null, color: dto.color ?? null, polygon: dto.polygon ?? null,
      animalIds: animalIds ? [...animalIds].sort() : null, editToken: dto.editToken ?? null,
    });

    return this.once(userId, farmId, 'PATCH', geofenceId, dto.operationId, hash, async (tx) => {
      // Everything below runs in ONE transaction: the fence row is locked first, so two editors take turns, and the herd rows are locked in id
      // order (no deadlock between two fences that exchange animals). The check and the write see the same state.
      const locked: any[] = await tx.$queryRaw(Prisma.sql`SELECT id FROM geofences WHERE id = ${geofenceId} AND "farmId" = ${farmId} FOR UPDATE`);
      if (!locked.length) throw new NotFoundException('Геозона не найдена');
      await this.lockAnimals(tx, farmId, animalIds ?? [], geofenceId);

      if (dto.editToken !== undefined) {
        const current = await this.loadDetail(tx, farmId, geofenceId);
        if (!current) throw new NotFoundException('Геозона не найдена');
        if (current.editToken !== dto.editToken) {
          throw new ConflictException({
            statusCode: 409, code: 'CONFLICT', reason: 'EDIT_CONFLICT', current,
            message: 'Загон уже изменён другим пользователем. Сверьте текущую версию и повторите.',
          });
        }
      }

      await tx.geofence.update({
        where: { id: geofenceId },
        data: {
          ...(dto.name && { name: dto.name.trim() }),
          ...(dto.color && { color: dto.color }),
          ...(dto.polygon && { polygonJson: dto.polygon as any, revision: { increment: 1 } }),
        },
      });

      if (animalIds) {
        // The listed animals become the herd of this pen; the others are released.
        await tx.animal.updateMany({
          where: { activeGeofenceId: geofenceId, farmId },
          data: { activeGeofenceId: null },
        });
        if (animalIds.length > 0) {
          await tx.animal.updateMany({
            where: { id: { in: animalIds }, farmId },
            data: { activeGeofenceId: geofenceId },
          });
        }
      }
      return { geofenceId };
    });
  }

  /** Locks the animal rows a write is about to move (the listed ones and the current herd of `fenceId`) in id order. */
  private async lockAnimals(tx: any, farmId: string, ids: string[], fenceId: string | null): Promise<void> {
    const byId = ids.length ? Prisma.sql`id IN (${Prisma.join(ids)})` : Prisma.sql`FALSE`;
    const byFence = fenceId ? Prisma.sql`"activeGeofenceId" = ${fenceId}` : Prisma.sql`FALSE`;
    await tx.$queryRaw(Prisma.sql`SELECT id FROM animals WHERE "farmId" = ${farmId} AND (${byId} OR ${byFence}) ORDER BY id FOR UPDATE`);
  }

  /**
   * Runs a fence write in one transaction. With an operation id the write is idempotent: the operation row is inserted first in the SAME transaction
   * (unique operationId), so of two concurrent copies one waits for the other to commit and then gets the stored answer; a copy that fails or is
   * refused leaves no row, so a retry runs again. Same id with another body, another user or another farm is refused with ONE answer that says
   * nothing about who owns the id. Without an id: as before (no row, no replay).
   */
  private async once(
    userId: string, farmId: string, method: 'POST' | 'PATCH', geofenceId: string | null, operationId: string | undefined, hash: string,
    work: (tx: any) => Promise<{ geofenceId: string }>,
  ): Promise<PenDetailDto> {
    const run = () =>
      this.prisma.$transaction(async (tx) => {
        if (operationId) {
          await tx.geofenceOperation.create({ data: { operationId, farmId, userId, method, geofenceId, requestHash: hash } });
        }
        const { geofenceId: id } = await work(tx);
        const detail = await this.loadDetail(tx, farmId, id);
        if (!detail) throw new NotFoundException('Геозона не найдена');
        if (operationId) {
          await tx.geofenceOperation.update({ where: { operationId }, data: { geofenceId: id, response: detail as any } });
        }
        return detail;
      });

    if (!operationId) return run();
    for (let attempt = 0; attempt < 3; attempt++) {
      const prev = await this.prisma.geofenceOperation.findUnique({ where: { operationId } });
      if (prev) return this.replayOrRefuse(prev, userId, farmId, hash);
      try {
        const detail = await run();
        // Old answers are not needed for ever: a repeat of a week-old save is not a lost reply any more. Best effort.
        this.prisma.geofenceOperation
          .deleteMany({ where: { createdAt: { lt: new Date(Date.now() - OPERATION_KEEP_MS) } } })
          .catch(() => undefined);
        return detail;
      } catch (e: any) {
        if (e?.code === 'P2002') continue; // the operation row of a concurrent copy: read its answer above
        throw e;
      }
    }
    throw new ConflictException({ statusCode: 409, code: 'CONFLICT', reason: 'OPERATION_ID_REUSED', message: OPERATION_REFUSED });
  }

  private replayOrRefuse(prev: any, userId: string, farmId: string, hash: string): PenDetailDto {
    const same = prev.farmId === farmId && prev.userId === userId && prev.requestHash === hash && prev.response;
    if (!same) throw new ConflictException({ statusCode: 409, code: 'CONFLICT', reason: 'OPERATION_ID_REUSED', message: OPERATION_REFUSED });
    return prev.response as PenDetailDto;
  }

  async deleteGeofence(userId: string, farmId: string, geofenceId: string): Promise<void> {
    const geofence = await this.prisma.geofence.findFirst({
      where: { id: geofenceId, farmId },
    });

    if (!geofence) {
      throw new NotFoundException('Геозона не найдена');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.animal.updateMany({ where: { activeGeofenceId: geofenceId, farmId }, data: { activeGeofenceId: null } });
      await tx.geofence.delete({ where: { id: geofenceId } });
    });
  }
}
