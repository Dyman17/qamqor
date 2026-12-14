import { CanActivate, ExecutionContext, ForbiddenException, HttpException, HttpStatus, Injectable, UnauthorizedException, createParamDecorator } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RateLimiterService } from '../common/rate-limit';
import { generateToken, hashToken } from '../common/tokens';

/** Bearer key of a gateway: "qgw_" + 32 random bytes (base64url). Only its SHA-256 is stored. */
export const GATEWAY_KEY_PREFIX = 'qgw_';
const BEARER = /^Bearer (qgw_[A-Za-z0-9_-]{43})$/;

/** Pings (and config reads) per minute per gateway key. */
export const GATEWAY_PINGS_PER_MIN = 300;

export interface GatewayPrincipal {
  id: string;
  farmId: string;
  name: string;
  /** Gateway.minIntervalSec: lower bound (with the global 60 s floor) of nextInterval through this base. */
  minIntervalSec: number;
}

export function generateGatewayKey(): { key: string; keyHash: string; keyPrefix: string } {
  const key = GATEWAY_KEY_PREFIX + generateToken();
  return { key, keyHash: hashToken(key), keyPrefix: key.slice(0, 8) };
}

/** The scope error of a gateway asking for a device that is not in its farm (also: unknown or unclaimed code). */
export function gatewayForbiddenDevice(): ForbiddenException {
  return new ForbiddenException({ statusCode: 403, code: 'GATEWAY_FORBIDDEN_DEVICE', message: 'Устройство не принадлежит хозяйству этой базы' });
}

/** Looks the bearer key up. null = no / malformed / unknown / revoked key (the caller decides what that means). */
export async function authenticateGateway(prisma: PrismaService, limiter: RateLimiterService | null, req: any): Promise<GatewayPrincipal | null> {
  const header = req?.headers?.authorization;
  if (typeof header !== 'string') return null;
  const m = BEARER.exec(header);
  if (!m) return null;
  const gw: any = await (prisma as any).gateway.findUnique({ where: { keyHash: hashToken(m[1]) } });
  if (!gw || gw.revokedAt) return null;
  if (limiter) {
    const r = limiter.limiter.consume(`gateway:${gw.id}`, GATEWAY_PINGS_PER_MIN, 60_000);
    if (!r.allowed) {
      throw new HttpException(
        { statusCode: 429, code: 'RATE_LIMITED', message: 'Слишком много запросов, попробуйте позже', retryAfterSec: r.retryAfterSec },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }
  return { id: gw.id, farmId: gw.farmId, name: gw.name, minIntervalSec: typeof gw.minIntervalSec === 'number' ? gw.minIntervalSec : 60 };
}

/**
 * Optional gateway identity: sets `request.gateway` (or null). A bad or revoked key is simply "no gateway":
 * whatever needs a gateway (transport LORA, seq/bootId, backfill, ...) then answers 400.
 */
@Injectable()
export class GatewayAuthGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService, private readonly limiter: RateLimiterService) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    req.gateway = await authenticateGateway(this.prisma, this.limiter, req);
    return true;
  }
}

/** Gateway-only routes (GET /gateway/config): 401 without a valid key. */
@Injectable()
export class GatewayRequiredGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService, private readonly limiter: RateLimiterService) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    req.gateway = await authenticateGateway(this.prisma, this.limiter, req);
    if (!req.gateway) throw new UnauthorizedException('Invalid gateway credentials');
    return true;
  }
}

/**
 * Gateway-only route whose own rate bucket is enforced by the route itself (the heartbeat: 6 per minute per key, GatewayHeartbeatRateGuard).
 * It does NOT draw from the shared 300 per minute `gateway:<id>` bucket of the packets, so a base that is draining a queue of packets
 * at the limit still gets its heartbeats through (a 429 on the heartbeat would make a healthy base look offline).
 */
@Injectable()
export class GatewayHeartbeatAuthGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    req.gateway = await authenticateGateway(this.prisma, null, req);
    if (!req.gateway) throw new UnauthorizedException('Invalid gateway credentials');
    return true;
  }
}

export const CurrentGateway = createParamDecorator((_d: unknown, ctx: ExecutionContext): GatewayPrincipal | null => {
  return ctx.switchToHttp().getRequest().gateway ?? null;
});
