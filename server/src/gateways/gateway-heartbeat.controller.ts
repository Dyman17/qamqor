import { Body, CanActivate, Controller, ExecutionContext, HttpCode, HttpException, HttpStatus, Injectable, Post, UseGuards } from '@nestjs/common';
import { CurrentGateway, GatewayHeartbeatAuthGuard, GatewayPrincipal } from './gateway-auth';
import { RateLimit, RateLimitGuard, RateLimiterService } from '../common/rate-limit';
import { HeartbeatDto } from './dto/gateway.dto';
import { GatewayLinkService } from './gateway-link.service';

/** Heartbeats per minute per base key (the 30 s cadence needs 2). */
export const GATEWAY_HEARTBEATS_PER_MIN = 6;

/** Per-KEY limit (RateLimitGuard keys by IP / body field only), run after the key has been authenticated. */
@Injectable()
export class GatewayHeartbeatRateGuard implements CanActivate {
  constructor(private readonly limiter: RateLimiterService) {}
  canActivate(context: ExecutionContext): boolean {
    const gw = context.switchToHttp().getRequest().gateway as GatewayPrincipal | null;
    const r = this.limiter.limiter.consume(`gateway-heartbeat:${gw?.id ?? 'none'}`, GATEWAY_HEARTBEATS_PER_MIN, 60_000);
    if (!r.allowed) {
      throw new HttpException(
        { statusCode: 429, code: 'RATE_LIMITED', message: 'Слишком много запросов, попробуйте позже', retryAfterSec: r.retryAfterSec },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}

/** POST /api/v1/gateway/heartbeat (bearer key of the base). hardware-v1, branch hardware-v1, not in production. */
@Controller('api/v1/gateway')
export class GatewayHeartbeatController {
  constructor(private readonly link: GatewayLinkService) {}

  @Post('heartbeat')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RateLimitGuard, GatewayHeartbeatAuthGuard, GatewayHeartbeatRateGuard)
  @RateLimit('gateway-heartbeat-ip', { limit: 120, windowMs: 60_000 })
  heartbeat(@CurrentGateway() gw: GatewayPrincipal, @Body() dto: HeartbeatDto) {
    return this.link.heartbeat(gw, dto);
  }
}
