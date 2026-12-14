import { IsIn, IsInt, Max, Min, ValidateIf } from 'class-validator';

/** CMD_ACK status (esp/core/qc_lora.h CmdAckStatus): 0 applied, 1 invalid argument, 2 unknown command, 3 expired / untrusted time. */
export const CMD_ACK_STATUSES = [0, 1, 2, 3] as const;
/** CONFIG_ACK status (esp/core/qc_lora.h CfgAckStatus): 0 applied, 1 CRC, 2 length, 3 geometry, 4 version. */
export const CFG_ACK_STATUSES = [0, 1, 2, 3, 4] as const;

const defined = (v: unknown) => v !== undefined;
const cmdGroup = (o: any) => defined(o.ackCmd) || defined(o.ackCmdStatus);
const cfgGroup = (o: any) => defined(o.ackCfg) || defined(o.ackCfgStatus);

/**
 * What a collar answered to a command / a config (hardware-v1, lora-safety). Shared by the telemetry body and a heartbeat entry.
 * `@ValidateIf(defined)` instead of `@IsOptional()` on purpose: IsOptional also lets `null` through, and a null here is a 400.
 * ackCmdStatus needs ackCmd; ackCfg and ackCfgStatus come only as a pair; `ackCmd` alone keeps meaning "applied".
 */
export abstract class AckFieldsDto {
  /** cmdSeq (uint32) of the radio command the collar answered. */
  @ValidateIf(cmdGroup)
  @IsInt()
  @Min(0)
  @Max(4294967295)
  ackCmd?: number;

  /** 0 applied (default when absent), 1 invalid argument, 2 unknown command, 3 expired / untrusted time. */
  @ValidateIf((o) => defined(o.ackCmdStatus))
  @IsInt()
  @IsIn([...CMD_ACK_STATUSES])
  ackCmdStatus?: 0 | 1 | 2 | 3;

  /** Config version the collar was offered (also a clear). */
  @ValidateIf(cfgGroup)
  @IsInt()
  @Min(1)
  @Max(4294967295)
  ackCfg?: number;

  /** 0 applied, 1 CRC, 2 length, 3 geometry, 4 version. */
  @ValidateIf(cfgGroup)
  @IsInt()
  @IsIn([...CFG_ACK_STATUSES])
  ackCfgStatus?: 0 | 1 | 2 | 3 | 4;
}
