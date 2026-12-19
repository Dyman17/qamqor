import { Module } from '@nestjs/common';
import { TelemetryController } from './telemetry.controller';
import { TelemetryService } from './telemetry.service';
import { TelemetryRetentionService } from './telemetry-retention.service';
import { GeofenceModule } from '../geofences/geofence.module';
import { AlertsModule } from '../alerts/alerts.module';
import { SignalsModule } from '../signals/signals.module';
import { RateLimitGuard, RateLimiterService } from '../common/rate-limit';
import { DeviceAuthGuard } from '../devices/device-auth.guard';
import { LiveViewersService } from './live-viewers.service';
import { CollarControlController } from './collar-control.controller';
import { CollarControlService } from './collar-control.service';
import { CollarConfigModule } from '../collar-config/collar-config.module';
import { GatewayAuthGuard } from '../gateways/gateway-auth';
import { DeviceCommandsService } from '../devices/device-commands.service';

@Module({
  imports: [GeofenceModule, AlertsModule, SignalsModule, CollarConfigModule],
  controllers: [TelemetryController, CollarControlController],
  providers: [DeviceCommandsService, TelemetryService, TelemetryRetentionService, CollarControlService, LiveViewersService, RateLimiterService, RateLimitGuard, DeviceAuthGuard, GatewayAuthGuard],
  exports: [TelemetryService, LiveViewersService],
})
export class TelemetryModule {}
