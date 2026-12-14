import { Module } from '@nestjs/common';
import { CollarConfigService } from './collar-config.service';
import { DeviceGeofenceController } from './device-geofence.controller';
import { RateLimitGuard, RateLimiterService } from '../common/rate-limit';
import { DeviceAuthGuard } from '../devices/device-auth.guard';
import { GatewayAuthGuard } from '../gateways/gateway-auth';

@Module({
  controllers: [DeviceGeofenceController],
  providers: [CollarConfigService, RateLimiterService, RateLimitGuard, DeviceAuthGuard, GatewayAuthGuard],
  exports: [CollarConfigService],
})
export class CollarConfigModule {}
