import { Controller, ForbiddenException, Get, Headers, HttpCode, HttpStatus, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { ConfigService } from '@nestjs/config';
import { CollarConfigService } from './collar-config.service';
import { DeviceAuthGuard } from '../devices/device-auth.guard';
import { GatewayAuthGuard } from '../gateways/gateway-auth';
import { CurrentDevice } from '../devices/current-device.decorator';
import { RateLimit, RateLimitGuard } from '../common/rate-limit';

const MIN = 60_000;

/** `If-None-Match` may carry several validators, weak ones ("W/") and `*`. */
export function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header.split(',').map((s) => s.trim().replace(/^W\//, '')).some((t) => t === etag || t === '*');
}

/**
 * GET /api/v1/device/geofence?code=12345678 - the config of a collar (hardware-v1, branch hardware-v1, not in
 * production). Authentication is that of the telemetry ping (the code; DeviceAuthGuard never creates a device for a
 * GET) plus, for a base, its bearer key, which also scopes it to its farm (403 GATEWAY_FORBIDDEN_DEVICE).
 * Because the answer carries the farm's border, a request WITHOUT a base key is refused unless
 * COLLAR_GEOFENCE_BY_CODE=true: the 8-digit code is an identity, not a secret.
 */
@Controller('api/v1/device')
export class DeviceGeofenceController {
  constructor(private readonly svc: CollarConfigService, private readonly config: ConfigService) {}

  @Get('geofence')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RateLimitGuard, GatewayAuthGuard, DeviceAuthGuard)
  @RateLimit(
    'device-geofence',
    { limit: 300, windowMs: MIN },
    { limit: 120, windowMs: MIN, keyField: 'code', headerField: 'x-device-code', perIp: false },
  )
  async getGeofence(
    @CurrentDevice() device: any,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Query('code') _code: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const viaGateway = !!(res.req as any).gateway;
    if (!viaGateway && this.config.get<string>('COLLAR_GEOFENCE_BY_CODE', 'false') !== 'true') {
      throw new ForbiddenException({ statusCode: 403, code: 'GATEWAY_KEY_REQUIRED', message: 'Конфигурация ошейника выдаётся только базе с ключом' });
    }
    const { body, etag } = await this.svc.describe(device);
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'private, no-cache');
    if (etagMatches(ifNoneMatch, etag)) {
      res.status(HttpStatus.NOT_MODIFIED);
      return undefined;
    }
    return body;
  }
}
