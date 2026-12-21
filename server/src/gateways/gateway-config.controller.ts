import { Controller, Get, HttpCode, HttpStatus, Optional, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { CollarConfigService } from '../collar-config/collar-config.service';
import { CurrentGateway, GatewayPrincipal, GatewayRequiredGuard } from './gateway-auth';
import { RateLimit, RateLimitGuard } from '../common/rate-limit';
import { gatewayCapabilities, isVoltageFieldEnabled } from '../telemetry/battery-range';

/** Server API level for bases: >= 2 means the extended telemetry fields of hardware-v1 are understood. */
export const GATEWAY_API_LEVEL = 2;

/**
 * GET /api/v1/gateway/config - for the base itself (bearer key). hardware-v1, branch hardware-v1, not in production.
 * The heartbeat (commands, intervals) is POST /api/v1/gateway/heartbeat, see gateway-heartbeat.controller.ts.
 */
@Controller('api/v1/gateway')
export class GatewayConfigController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly collar: CollarConfigService,
    @Optional() private readonly env?: ConfigService,
  ) {}

  @Get('config')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RateLimitGuard, GatewayRequiredGuard)
  @RateLimit('gateway-config', { limit: 60, windowMs: 60_000 })
  async config(@CurrentGateway() gw: GatewayPrincipal) {
    const [gateway, devices]: [any, any[]] = await Promise.all([
      this.prisma.gateway.findUnique({ where: { id: gw.id }, select: { minIntervalSec: true } }),
      this.prisma.device.findMany({
        where: { farmId: gw.farmId, isSimulated: false },
        include: { animal: { include: { activeGeofence: true } } },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    const out: Array<{ code: string; cfgVersion: number; hasFence: boolean; cleared?: true }> = [];
    for (const d of devices) {
      if (!d.code) continue;
      const r = await this.collar.resolve(d);
      out.push({ code: d.code, cfgVersion: r.version, hasFence: r.hasFence, ...(r.cleared && { cleared: true as const }) });
    }
    // Same source and same predicate as the telemetry service's batteryMv check (ConfigService reads process.env too).
    const voltageEnabled = isVoltageFieldEnabled(this.env ? this.env.get<string>('COLLAR_BATTERY_ENABLED', 'false') : process.env.COLLAR_BATTERY_ENABLED);
    return { apiLevel: GATEWAY_API_LEVEL, gatewayId: gw.id, minIntervalSec: gateway?.minIntervalSec ?? 60, capabilities: gatewayCapabilities(voltageEnabled), devices: out };
  }
}
