import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { exteriorRing, polygonAreaHa, polygonProblem } from '../geofences/polygon';
import { controlModeExpiresAt, isControlModeExpired } from '../devices/control-mode';
import { BlobDto, POLICY_MANUAL_MODE, POLICY_SIGNALS_ENABLED, buildQlc1, toBlobDto } from './config-blob';
import { E7Point, SimplifyResult, DEFAULT_MAX_DEVIATION_M, ringToE7, simplifyConservative } from './polygon-simplify';

/** How long a config version is valid on the collar, and when it is renewed (a renewal is a NEW version: the
 *  collar installs only a strictly higher version, an equal one is just acknowledged). */
export const CFG_VALIDITY_SEC = 14 * 24 * 3600;
export const CFG_RENEW_BELOW_SEC = CFG_VALIDITY_SEC / 2;
export const MAX_CFG_VERSION = 0xffffffff;
/** Stored in Device.cfgBlobHash by a "cleared" config: the collar must drop its fence (radio CONFIG_CLEAR). Not a hash. */
export const CFG_CLEARED_HASH = 'CLEARED';

export type ControlModeName = 'AUTO' | 'GPS_MANUAL' | 'MANUAL';

export interface ModeInfo {
  controlMode: ControlModeName;
  autoSignals: boolean;
  zoneAuthority: 'COLLAR' | 'SERVER';
  expiresInMin: number | null;
}

export interface CollarConfigPlan {
  hasFence: boolean;
  /** Why there is no fence (null when there is one). */
  reason: string | null;
  species: string | null;
  geofenceId: string | null;
  revision: number | null;
  vertices: E7Point[] | null;
  fence: { originalVertices: number; vertices: number; maxDeviationM: number; areaHa: number } | null;
  policyFlags: number;
  boundaryMarginM: number;
  /** Hash of everything inside the blob except configVersion and validUntil. */
  blobHash: string | null;
  mode: ModeInfo;
}

export interface ResolvedConfig extends CollarConfigPlan {
  /** Persisted monotonic per-device uint32 (0 = never built). */
  version: number;
  validUntil: number | null;
  blob: Buffer | null;
  /** The persisted config is a clear: the farmer removed the fence and the collar must drop its copy. */
  cleared: boolean;
}

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const isClearedRow = (d: any): boolean => d.cfgBlobHash === CFG_CLEARED_HASH && (num(d.cfgVersion) ?? 0) > 0;
const copyCfg = (to: any, from: any) => {
  to.cfgVersion = from.cfgVersion; to.cfgBlobHash = from.cfgBlobHash; to.cfgValidUntil = from.cfgValidUntil; to.cfgVersionAt = from.cfgVersionAt;
};

@Injectable()
export class CollarConfigService {
  private readonly cache = new Map<string, SimplifyResult>();
  private static readonly CACHE_MAX = 256;

  constructor(private readonly prisma: PrismaService, @Optional() private readonly config?: ConfigService) {}

  private env(key: string, def: string): string {
    return this.config?.get<string>(key, def) ?? def;
  }

  private simplify(polygonJson: any): SimplifyResult {
    const key = createHash('sha1').update(JSON.stringify(polygonJson ?? null)).digest('hex');
    const hit = this.cache.get(key);
    if (hit) return hit;
    const ring = exteriorRing(polygonJson);
    const res: SimplifyResult = ring
      ? simplifyConservative(ringToE7(ring as Array<[number, number]>), { maxDeviationM: DEFAULT_MAX_DEVIATION_M })
      : { ok: false, reason: 'INVALID_POLYGON' };
    if (this.cache.size >= CollarConfigService.CACHE_MAX) this.cache.delete(this.cache.keys().next().value as string);
    this.cache.set(key, res);
    return res;
  }

  modeOf(device: any, nowMs: number): ModeInfo {
    const ttlMs = (parseInt(this.env('CONTROL_MODE_TTL_MIN', '120'), 10) || 120) * 60_000;
    const real = !!device.animal && !device.isSimulated;
    const stored: ControlModeName = device.controlMode === 'GPS_MANUAL' || device.controlMode === 'MANUAL' ? device.controlMode : 'AUTO';
    const controlMode: ControlModeName = real && stored !== 'AUTO' && !isControlModeExpired(device, nowMs, ttlMs) ? stored : 'AUTO';
    // Autonomous signals need an explicit per-device opt-in (default false = shadow mode, policyFlags 0).
    const autoSignals = controlMode === 'AUTO' && real && device.autonomousSignals === true;
    const exp = controlMode === 'AUTO' ? null : controlModeExpiresAt(device, ttlMs);
    return {
      controlMode,
      autoSignals,
      zoneAuthority: autoSignals ? 'COLLAR' : 'SERVER',
      expiresInMin: exp ? Math.max(0, Math.ceil((exp.getTime() - nowMs) / 60_000)) : null,
    };
  }

  /** Pure: what the blob would contain for this device (no database access). */
  plan(device: any, nowMs: number = Date.now()): CollarConfigPlan {
    const mode = this.modeOf(device, nowMs);
    const animal = device.animal;
    const gf = animal?.activeGeofence;
    const policyFlags = mode.controlMode === 'MANUAL' ? POLICY_MANUAL_MODE : mode.autoSignals ? POLICY_SIGNALS_ENABLED : 0;
    const none = (reason: string): CollarConfigPlan => ({
      hasFence: false, reason, species: animal?.species ?? null, geofenceId: gf?.id ?? null, revision: gf?.revision ?? null,
      vertices: null, fence: null, policyFlags, boundaryMarginM: 0, blobHash: null, mode,
    });
    if (!device.farmId) return none('NOT_CLAIMED');
    if (!animal) return none('NO_ANIMAL');
    if (!gf) return none('NO_FENCE');
    if (polygonProblem(gf.polygonJson) !== null) return none('INVALID_BOUNDARY');
    const s = this.simplify(gf.polygonJson);
    if (s.ok === false) return none(s.reason);
    const boundaryMarginM = 0; // stored by the collar, unused by its geometry (esp/core/README.md)
    const blobHash = createHash('sha256')
      .update(`QLC1|${boundaryMarginM}|${policyFlags}|${s.vertices.map((v) => `${v.lat},${v.lon}`).join(';')}`)
      .digest('hex')
      .slice(0, 16);
    const closed = [...s.vertices, s.vertices[0]].map((v) => [v.lon / 1e7, v.lat / 1e7]);
    return {
      hasFence: true, reason: null, species: animal.species ?? null, geofenceId: gf.id, revision: gf.revision ?? 1,
      vertices: s.vertices,
      fence: {
        originalVertices: s.originalVertices, vertices: s.vertices.length, maxDeviationM: s.maxDeviationM,
        areaHa: polygonAreaHa({ type: 'Polygon', coordinates: [closed] }),
      },
      policyFlags, boundaryMarginM, blobHash, mode,
    };
  }

  /**
   * Plan + the persisted version. The version is a per-device uint32 that only grows: it is bumped (compare and
   * set on the previous value, so concurrent callers never hand out the same number twice) when the blob content
   * changed or when the validity is under half of CFG_VALIDITY_SEC. Mutates `device` with the new values.
   */
  async resolve(device: any, nowMs: number = Date.now()): Promise<ResolvedConfig> {
    const plan = this.plan(device, nowMs);
    if (!plan.hasFence) return this.resolveNoFence(plan, device, nowMs);
    const nowSec = Math.floor(nowMs / 1000);
    for (let attempt = 0; attempt < 4; attempt++) {
      const curV = num(device.cfgVersion);
      const curUntil = num(device.cfgValidUntil);
      const due = curV === null || device.cfgBlobHash !== plan.blobHash || curUntil === null || curUntil - nowSec < CFG_RENEW_BELOW_SEC;
      if (!due) break;
      const nextV = (curV ?? 0) + 1;
      if (nextV > MAX_CFG_VERSION) {
        return { ...plan, hasFence: false, reason: 'VERSION_EXHAUSTED', vertices: null, fence: null, blobHash: null, version: curV ?? 0, validUntil: curUntil, blob: null, cleared: false };
      }
      const nextUntil = nowSec + CFG_VALIDITY_SEC;
      const r = await this.prisma.device.updateMany({
        where: { id: device.id, cfgVersion: curV === null ? null : BigInt(curV) },
        data: { cfgVersion: BigInt(nextV), cfgBlobHash: plan.blobHash, cfgValidUntil: BigInt(nextUntil), cfgVersionAt: new Date(nowMs) },
      });
      if (r.count === 1) {
        device.cfgVersion = BigInt(nextV);
        device.cfgBlobHash = plan.blobHash;
        device.cfgValidUntil = BigInt(nextUntil);
        device.cfgVersionAt = new Date(nowMs);
        break;
      }
      // Lost the race: take the winner's state and decide again.
      const fresh: any = await this.prisma.device.findUnique({ where: { id: device.id } });
      if (!fresh) break;
      device.cfgVersion = fresh.cfgVersion; device.cfgBlobHash = fresh.cfgBlobHash; device.cfgValidUntil = fresh.cfgValidUntil; device.cfgVersionAt = fresh.cfgVersionAt;
    }
    const version = num(device.cfgVersion) ?? 0;
    const validUntil = num(device.cfgValidUntil);
    if (version <= 0 || validUntil === null || device.cfgBlobHash !== plan.blobHash) {
      // Could not settle a consistent version (database trouble): fail closed, no fence.
      return { ...plan, hasFence: false, reason: 'VERSION_UNAVAILABLE', vertices: null, fence: null, blobHash: null, version, validUntil, blob: null, cleared: false };
    }
    const blob = buildQlc1({
      configVersion: version, vertices: plan.vertices as E7Point[], boundaryMarginM: plan.boundaryMarginM,
      validUntil, policyFlags: plan.policyFlags,
    });
    return { ...plan, version, validUntil, blob, cleared: false };
  }

  /**
   * No fence in the plan. If the collar was ever given a config and the reason is intentional or permanent (no animal, no
   * fence, a broken or unsimplifiable boundary: the old polygon is no longer the owner's fence), ONE new version is issued
   * that means "drop the fence" (cfgBlobHash CFG_CLEARED_HASH, no validity). Compare and set on the previous version, so
   * concurrent callers issue it once. Never for an unclaimed device, never renewed, never past the version limit.
   */
  private async resolveNoFence(plan: CollarConfigPlan, device: any, nowMs: number): Promise<ResolvedConfig> {
    const plain = (): ResolvedConfig => ({
      ...plan, version: num(device.cfgVersion) ?? 0, validUntil: num(device.cfgValidUntil), blob: null, cleared: isClearedRow(device),
    });
    if (plan.reason === 'NOT_CLAIMED') return plain();
    let cur = plan;
    for (let attempt = 0; attempt < 4; attempt++) {
      const curV = num(device.cfgVersion) ?? 0;
      if (curV <= 0 || isClearedRow(device)) break;
      const nextV = curV + 1;
      if (nextV > MAX_CFG_VERSION) return { ...cur, reason: 'VERSION_EXHAUSTED', version: curV, validUntil: num(device.cfgValidUntil), blob: null, cleared: false };
      const r = await this.prisma.device.updateMany({
        where: { id: device.id, cfgVersion: BigInt(curV) },
        data: { cfgVersion: BigInt(nextV), cfgBlobHash: CFG_CLEARED_HASH, cfgValidUntil: null, cfgVersionAt: new Date(nowMs) },
      });
      if (r.count === 1) {
        device.cfgVersion = BigInt(nextV);
        device.cfgBlobHash = CFG_CLEARED_HASH;
        device.cfgValidUntil = null;
        device.cfgVersionAt = new Date(nowMs);
        break;
      }
      // Lost the race: take the winner's state, and look at the fence again (it may have been assigned meanwhile).
      const fresh: any = await this.prisma.device.findUnique({ where: { id: device.id }, include: { animal: { include: { activeGeofence: true } } } });
      if (!fresh) break;
      copyCfg(device, fresh);
      const replan = this.plan(fresh, nowMs);
      if (replan.hasFence) {
        const out = await this.resolve(fresh, nowMs);
        copyCfg(device, fresh);
        return out;
      }
      if (replan.reason === 'NOT_CLAIMED') return plain();
      cur = replan;
    }
    return { ...cur, version: num(device.cfgVersion) ?? 0, validUntil: num(device.cfgValidUntil), blob: null, cleared: isClearedRow(device) };
  }

  /** The `cfg` object of an extended telemetry response. `stale` only when the collar reported its version. */
  async telemetryCfg(device: any, reportedVersion: number | undefined, nowMs: number = Date.now()) {
    const r = await this.resolve(device, nowMs);
    return {
      version: r.version,
      hasFence: r.hasFence,
      ...(r.cleared && { cleared: true }),
      ...(reportedVersion !== undefined && { stale: reportedVersion !== r.version }),
    };
  }

  private async caps(farmId: string | null): Promise<{ sound: number | null; vibration: number | null }> {
    if (!farmId) return { sound: null, vibration: null };
    const rows: any[] = await this.prisma.signalLimit.findMany({ where: { farmId } });
    const of = (level: string) => {
      const r = rows.find((x) => x.level === level);
      return r && !r.unlimited && typeof r.dailyLimit === 'number' ? r.dailyLimit : null;
    };
    return { sound: of('SOUND'), vibration: of('VIBRATION') };
  }

  /** Body and ETag of GET /device/geofence. The ETag does not depend on the (ticking) `expiresInMin`. */
  async describe(device: any, nowMs: number = Date.now()): Promise<{ body: GeofenceResponse; etag: string }> {
    const r = await this.resolve(device, nowMs);
    const caps = await this.caps(device.farmId ?? null);
    const body: GeofenceResponse = {
      code: device.code,
      configVersion: r.version,
      revision: r.hasFence ? r.revision : null,
      hasFence: r.hasFence,
      cleared: r.cleared,
      reason: r.reason,
      species: r.species,
      fence: r.fence,
      validUntil: r.hasFence ? r.validUntil : null,
      profile: {
        zones: { greenM: 20, yellowM: 5, orangeM: 0, escapeDistM: 100, escapeSpeedKmh: 15, minAccuracyM: 35 },
        signals: {
          cooldownSec: parseInt(this.env('SIGNAL_COOLDOWN_SEC', '30'), 10) || 0,
          dailyCapSound: caps.sound, dailyCapVibration: caps.vibration,
          vibrationMs: 3000, toneMinHz: 800, toneMaxHz: 2400,
        },
      },
      mode: r.mode,
      blob: r.blob ? toBlobDto(r.blob) : null,
    };
    const stable = JSON.stringify(canonical({ ...body, mode: { ...body.mode, expiresInMin: null } }));
    return { body, etag: `"${createHash('sha256').update(stable).digest('hex').slice(0, 16)}"` };
  }
}

export interface GeofenceResponse {
  code: string;
  /** Per-device monotonic uint32; the version inside the blob. 0 = no config was ever built. */
  configVersion: number;
  /** Geofence.revision (for people), null without a fence. */
  revision: number | null;
  hasFence: boolean;
  /** Additive: true when configVersion is a clear (the farmer removed the fence; the collar must drop its copy). */
  cleared: boolean;
  /** Why hasFence is false. */
  reason: string | null;
  species: string | null;
  fence: { originalVertices: number; vertices: number; maxDeviationM: number; areaHa: number } | null;
  /** Unix seconds; after it the collar treats its protection as unavailable. */
  validUntil: number | null;
  profile: {
    zones: Record<string, number>;
    signals: { cooldownSec: number; dailyCapSound: number | null; dailyCapVibration: number | null; vibrationMs: number; toneMinHz: number; toneMaxHz: number };
  };
  mode: ModeInfo;
  blob: BlobDto | null;
}

/** Key-sorted copy (for hashing). */
export function canonical(v: any): any {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])]));
  return v;
}
