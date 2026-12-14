import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { GatewaysService } from './gateways.service';
import { CreateGatewayDto, UpdateGatewayDto } from './dto/gateway.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { FarmAccessGuard } from '../farms/farm-access.guard';
import { PermissionsGuard } from '../farms/permissions.guard';
import { FarmRoles } from '../farms/roles.decorator';
import { FarmId } from '../farms/farm-context.decorator';

/** hardware-v1 (branch hardware-v1, not in production). Owner manages bases, any member reads. */
@Controller('api/v1/gateways')
@UseGuards(JwtAuthGuard, FarmAccessGuard, PermissionsGuard)
export class GatewaysController {
  constructor(private readonly gateways: GatewaysService) {}

  @Get()
  list(@FarmId() farmId: string) {
    return this.gateways.list(farmId);
  }

  @Get(':id')
  get(@FarmId() farmId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.gateways.get(farmId, id);
  }

  /** `{gateway, key}`: the key is shown exactly once. */
  @Post()
  @FarmRoles('OWNER')
  create(@FarmId() farmId: string, @Body() dto: CreateGatewayDto) {
    return this.gateways.create(farmId, dto);
  }

  @Patch(':id')
  @FarmRoles('OWNER')
  update(@FarmId() farmId: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateGatewayDto) {
    return this.gateways.update(farmId, id, dto);
  }

  @Post(':id/rotate-key')
  @HttpCode(HttpStatus.OK)
  @FarmRoles('OWNER')
  rotate(@FarmId() farmId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.gateways.rotateKey(farmId, id);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @FarmRoles('OWNER')
  async revoke(@FarmId() farmId: string, @Param('id', ParseUUIDPipe) id: string) {
    await this.gateways.revoke(farmId, id);
  }
}
