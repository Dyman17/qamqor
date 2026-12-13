import { Module } from '@nestjs/common';
import { GatewaysController } from './gateways.controller';
import { GatewayConfigController } from './gateway-config.controller';
import { GatewaysService } from './gateways.service';
import { CollarConfigModule } from '../collar-config/collar-config.module';
import { RateLimitGuard, RateLimiterService } from '../common/rate-limit';
import { GatewayRequiredGuard } from './gateway-auth';

@Module({
  imports: [CollarConfigModule],
  controllers: [GatewaysController, GatewayConfigController],
  providers: [GatewaysService, RateLimiterService, RateLimitGuard, GatewayRequiredGuard],
  exports: [GatewaysService],
})
export class GatewaysModule {}
