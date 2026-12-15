import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Put, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthenticatedUser } from '../auth/current-user.decorator';
import { FarmAccessGuard } from '../farms/farm-access.guard';
import { FarmId } from '../farms/farm-context.decorator';
import { RateLimit, RateLimitGuard } from '../common/rate-limit';
import { PutInstallationDto } from './dto/push.dto';
import { PushService } from './push.service';

const MIN = 60_000;

@Controller('api/v1/push')
export class PushController {
  constructor(private readonly push: PushService) {}

  /** Is push configured on this server? (JWT only; the answer is the same for every user.) */
  @Get('status')
  @UseGuards(JwtAuthGuard)
  status() {
    return { available: this.push.available };
  }

  /** Creates or replaces the subscription. Owner = the token's user, farm = x-farm-id (membership checked). */
  @Put('installations/:id')
  @UseGuards(JwtAuthGuard, FarmAccessGuard, RateLimitGuard)
  @RateLimit('push-put', { limit: 30, windowMs: MIN, perUser: true }, { limit: 120, windowMs: MIN })
  put(
    @CurrentUser() user: AuthenticatedUser,
    @FarmId() farmId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PutInstallationDto,
  ) {
    return this.push.put(user.id, farmId, id, dto);
  }

  /** Removes the caller's own subscription (JWT only, so that logging out or leaving a farm can always unsubscribe). Idempotent. */
  @Delete('installations/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(JwtAuthGuard, RateLimitGuard)
  @RateLimit('push-delete', { limit: 60, windowMs: MIN, perUser: true }, { limit: 240, windowMs: MIN })
  async remove(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.push.remove(user.id, id);
  }
}
