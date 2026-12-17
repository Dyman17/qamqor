import {
  Controller,
  Get,
  Post,
  Patch,
  Put,
  Delete,
  Param,
  Body,
  UseGuards,
  HttpCode,
  HttpStatus,
  ParseUUIDPipe,
} from '@nestjs/common';
import { FarmsService } from './farms.service';
import { CreateFarmDto, UpdateFarmDto } from './dto/farm.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthenticatedUser } from '../auth/current-user.decorator';
import { parseSignalLimits } from './signal-limits';
import { InvitationsService } from './invitations.service';
import { CreateInvitationDto } from './dto/invitation.dto';
import { RateLimit, RateLimitGuard } from '../common/rate-limit';

/**
 * Farm routes address the farm by `:id` (not by x-farm-id); the service checks
 * membership/role itself (owner-only routes: FORBIDDEN_ROLE for workers).
 */
@Controller('api/v1/farms')
@UseGuards(JwtAuthGuard)
export class FarmsController {
  constructor(
    private readonly farmsService: FarmsService,
    private readonly invitations: InvitationsService,
  ) {}

  @Get()
  async listFarms(@CurrentUser() user: AuthenticatedUser) {
    return this.farmsService.listUserFarms(user.id);
  }

  @Post()
  async createFarm(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateFarmDto) {
    return this.farmsService.createFarm(user.id, dto);
  }

  @Get(':id')
  async getFarm(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) farmId: string) {
    return this.farmsService.getFarmById(user.id, farmId);
  }

  @Patch(':id')
  async updateFarm(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) farmId: string,
    @Body() dto: UpdateFarmDto,
  ) {
    return this.farmsService.updateFarm(user.id, farmId, dto);
  }

  @Get(':id/members')
  async listMembers(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) farmId: string) {
    const members = await this.farmsService.listMembers(user.id, farmId);
    const invitations = await this.invitations.list(user.id, farmId);
    return { members, invitations };
  }

  @Post(':id/invitations')
  @UseGuards(RateLimitGuard)
  @RateLimit('farm-invite', { limit: 10, windowMs: 60 * 60_000, perUser: true, perIp: false })
  async createInvitation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) farmId: string,
    @Body() dto: CreateInvitationDto,
  ) {
    return this.invitations.create(user.id, farmId, dto.email, dto.lang);
  }

  @Delete(':id/invitations/:invId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async revokeInvitation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) farmId: string,
    @Param('invId', ParseUUIDPipe) invitationId: string,
  ) {
    await this.invitations.revoke(user.id, farmId, invitationId);
  }

  @Delete(':id/members/:userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeMember(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) farmId: string,
    @Param('userId', ParseUUIDPipe) targetUserId: string,
  ) {
    await this.farmsService.removeMember(user.id, farmId, targetUserId);
  }

  @Get(':id/signal-limits')
  async getSignalLimits(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) farmId: string) {
    return this.farmsService.getSignalLimits(user.id, farmId);
  }

  @Put(':id/signal-limits')
  async putSignalLimits(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) farmId: string,
    @Body() body: unknown,
  ) {
    return this.farmsService.putSignalLimits(user.id, farmId, parseSignalLimits(body));
  }
}
