import { Module } from '@nestjs/common';
import { FarmsController } from './farms.controller';
import { FarmsService } from './farms.service';
import { InvitationsService } from './invitations.service';
import { RateLimitGuard, RateLimiterService } from '../common/rate-limit';

@Module({
  controllers: [FarmsController],
  providers: [FarmsService, InvitationsService, RateLimiterService, RateLimitGuard],
  exports: [FarmsService],
})
export class FarmsModule {}

