import { Module } from '@nestjs/common';
import { GatewaysController } from './gateways.controller';
import { GatewayConfigController } from './gateway-config.controller';
import { GatewayHeartbeatController, GatewayHeartbeatRateGuard } from './gateway-heartbeat.controller';
import { GatewayLinkService } from './gateway-link.service';
import { GatewaysService } from './gateways.service';
import { CollarConfigModule } from '../collar-config/collar-config.module';
import { TelemetryModule } from '../telemetry/telemetry.module';
import { AlertsModule } from '../alerts/alerts.module';
import { RateLimitGuard, RateLimiterService } from '../common/rate-limit';
import { GatewayHeartbeatAuthGuard, GatewayRequiredGuard } from './gateway-auth';
import { DeviceCommandsService } from '../devices/device-commands.service';

@Module({
  imports: [CollarConfigModule, TelemetryModule, AlertsModule],
  controllers: [GatewaysController, GatewayConfigController, GatewayHeartbeatController],
  providers: [GatewaysService, GatewayLinkService, DeviceCommandsService, RateLimiterService, RateLimitGuard, GatewayRequiredGuard, GatewayHeartbeatAuthGuard, GatewayHeartbeatRateGuard],
  exports: [GatewaysService],
})
export class GatewaysModule {}
