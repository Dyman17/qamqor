import { Type } from 'class-transformer';
import { AckFieldsDto } from '../../telemetry/dto/ack-fields.dto';
import { ArrayMaxSize, IsArray, IsIn, IsNotEmpty, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, IsInt, ValidateIf, ValidateNested } from 'class-validator';

export class CreateGatewayDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name!: string;

  @IsOptional() @IsNumber({ allowNaN: false, allowInfinity: false }) @Min(-90) @Max(90)
  lat?: number;

  @IsOptional() @IsNumber({ allowNaN: false, allowInfinity: false }) @Min(-180) @Max(180)
  lng?: number;
}

export class UpdateGatewayDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(80)
  name?: string;

  @IsOptional() @IsNumber({ allowNaN: false, allowInfinity: false }) @Min(-90) @Max(90)
  lat?: number;

  @IsOptional() @IsNumber({ allowNaN: false, allowInfinity: false }) @Min(-180) @Max(180)
  lng?: number;

  /** Lower bound of nextInterval for LoRa pings through this base (airtime budget). Never below 60 s (lora-protocol.md). */
  @IsOptional() @IsInt() @Min(60) @Max(3600)
  minIntervalSec?: number;
}

// ---- heartbeat (POST /api/v1/gateway/heartbeat). Strict: unknown fields are 400, arrays are capped. ----

export const HEARTBEAT_MAX_HEARD = 50;
export const HEARTBEAT_MAX_UNKNOWN = 50;
export const HEARTBEAT_MAX_ACKS = 100;

export class HeardCollarDto {
  @IsString() @Matches(/^[0-9]{8}$/, { message: 'code: ровно 8 цифр' })
  code!: string;

  @IsOptional() @IsNumber({ allowNaN: false, allowInfinity: false }) @Min(-150) @Max(0)
  rssi?: number;

  @IsOptional() @IsNumber({ allowNaN: false, allowInfinity: false }) @Min(-30) @Max(20)
  snr?: number;

  /** Seconds since the base last heard this collar. */
  @IsOptional() @IsInt() @Min(0) @Max(86400)
  ageSec?: number;
}

/**
 * One collar answer the base could not attach to a telemetry packet (a standalone CMD_ACK / CONFIG_ACK / STATUS). One entry reports ONE
 * operation: a command (`ackCmd`, `ackCmdStatus`) or a config (`ackCfg` + `ackCfgStatus`), never both (checked by the service, 400).
 * `cfgVersion` = the version the collar says it runs (CMD_ACK.appliedConfigVersion / STATUS.configVersion). `bootId` = the radio header boot
 * id of the frame (the same persisted counter as the boot id of samples): a config CONFIRMATION (cfgVersion, ackCfg status 0) from this
 * entry counts only with a bootId >= the last accepted telemetry boot of the collar, and a refusal of a lower one is ignored; it is never
 * stored as a sample id. `txSeq` is for the base's own diagnostics only.
 */
export class AckEntryDto extends AckFieldsDto {
  @IsString() @Matches(/^[0-9]{8}$/, { message: 'code: ровно 8 цифр' })
  code!: string;

  @ValidateIf((o) => o.cfgVersion !== undefined) @IsInt() @Min(0) @Max(4294967295)
  cfgVersion?: number;

  @ValidateIf((o) => o.bootId !== undefined) @IsInt() @Min(0) @Max(4294967295)
  bootId?: number;

  @ValidateIf((o) => o.txSeq !== undefined) @IsInt() @Min(0) @Max(65535)
  txSeq?: number;
}

export class HeartbeatDto {
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9._+-]{1,40}$/, { message: 'firmwareVersion: до 40 символов (латиница, цифры, . _ + -)' })
  firmwareVersion?: string;

  @IsOptional() @IsIn(['CELL', 'WIFI', 'ETHERNET', 'UNKNOWN'])
  backhaul?: 'CELL' | 'WIFI' | 'ETHERNET' | 'UNKNOWN';

  @IsOptional() @IsInt() @Min(-150) @Max(0)
  backhaulRssi?: number;

  @IsOptional() @IsInt() @Min(0) @Max(315_360_000)
  uptimeSec?: number;

  /** Packets waiting on the base because the internet was down. */
  @IsOptional() @IsInt() @Min(0) @Max(100_000)
  queueDepth?: number;

  @IsOptional() @IsInt() @Min(-86_400_000) @Max(86_400_000)
  clockSkewMs?: number;

  @IsOptional() @IsArray() @ArrayMaxSize(HEARTBEAT_MAX_HEARD) @ValidateNested({ each: true }) @Type(() => HeardCollarDto)
  heard?: HeardCollarDto[];

  /** Codes the base heard but cannot authenticate / does not know. Codes only. */
  @IsOptional() @IsArray() @ArrayMaxSize(HEARTBEAT_MAX_UNKNOWN) @IsString({ each: true }) @Matches(/^[0-9]{8}$/, { each: true, message: 'unknownHeard: коды по 8 цифр' })
  unknownHeard?: string[];

  /** lora-safety: answers of collars (refusals included), processed BEFORE the pending commands and cfgChanged are chosen. */
  @IsOptional() @IsArray() @ArrayMaxSize(HEARTBEAT_MAX_ACKS) @ValidateNested({ each: true }) @Type(() => AckEntryDto)
  acks?: AckEntryDto[];
}
