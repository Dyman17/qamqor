import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  ValidateIf,
  ValidateNested,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { DeviceTelemetryRequestDto, TelemetryEventDto } from '@qamqor/contracts';
import { AckFieldsDto } from './ack-fields.dto';

const hasCoords = (o: any) =>
  (o.latitude !== undefined && o.latitude !== null) ||
  (o.longitude !== undefined && o.longitude !== null) ||
  (o.accuracy !== undefined && o.accuracy !== null);

export class DeviceTelemetryDto extends AckFieldsDto implements DeviceTelemetryRequestDto {
  /** 8-digit device code; identifies the collar (the guard also accepts the X-Device-Code header). */
  @IsOptional()
  @IsString()
  @Matches(/^[0-9]{8}$/, { message: 'code: ровно 8 цифр' })
  code?: string;

  /** Legacy; overwritten by the controller from the authenticated device. */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @Matches(/^[A-Za-z0-9_-]{3,40}$/, { message: 'deviceId: 3-40 символов (латиница, цифры, _ и -)' })
  deviceId?: string;

  /** ISO 8601 with a time zone designator; the acceptance window is checked by the service. */
  // With a fix the timestamp is required, unless a LoRa packet carries `ageSec` instead or says its clock was not valid (timeValid false, gateway only).
  @ValidateIf(
    (o) =>
      o.timestamp !== undefined ||
      (o.ageSec === undefined && o.timeValid !== false && ((o.latitude !== undefined && o.latitude !== null) || (o.longitude !== undefined && o.longitude !== null))),
  )
  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(/(Z|[+-]\d{2}:?\d{2})$/, { message: 'timestamp: нужен часовой пояс (Z или +hh:mm)' })
  @MaxLength(40)
  timestamp?: string;

  /** Optional as a pair: a pulse-only ping (no GPS fix) omits latitude, longitude and accuracy. */
  @ValidateIf(hasCoords)
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number;

  @ValidateIf(hasCoords)
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number;

  @ValidateIf(hasCoords)
  @IsNumber()
  @Min(0)
  @Max(100000)
  accuracy?: number;

  /** RSSI, dBm. */
  @IsOptional()
  @IsNumber()
  @Min(-130)
  @Max(0)
  signal?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(300)
  speedKmh?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(99)
  hdop?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(64)
  satellites?: number;

  /** Pulse, BPM; null when the sensor has no contact. */
  @IsOptional()
  @IsInt()
  @Min(20)
  @Max(250)
  heartRate?: number | null;

  // ---- hardware-v1 (branch hardware-v1, not in production): all optional; see docs/architecture/api-contract.md ----

  /** Default WIFI. LORA needs a valid gateway key (otherwise 400). */
  @IsOptional()
  @IsIn(['WIFI', 'LORA', 'CELL'])
  transport?: 'WIFI' | 'LORA' | 'CELL';

  /** RSSI measured by the base, dBm. Gateway only. The legacy `signal` keeps its -130..0 range. */
  @IsOptional()
  @IsNumber()
  @Min(-150)
  @Max(0)
  rssi?: number;

  @IsOptional()
  @IsNumber()
  @Min(-30)
  @Max(20)
  snr?: number;

  /** uint16 packet counter of the collar; with `bootId` the dedupe key (deviceId, bootId, seq). Gateway only. */
  @ValidateIf((o) => o.seq !== undefined || o.bootId !== undefined)
  @IsInt()
  @Min(0)
  @Max(65535)
  seq?: number;

  /** uint32 boot counter of the collar. Gateway only. */
  @ValidateIf((o) => o.seq !== undefined || o.bootId !== undefined)
  @IsInt()
  @Min(0)
  @Max(4294967295)
  bootId?: number;

  /** Age of the sample when the base forwarded it; the server derives timestamp = receivedAt - ageSec (timestamp wins when both are sent). */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(86400)
  ageSec?: number;

  /**
   * Gateway only, default true. false = the collar's clock was not valid when the sample was taken: `timestamp` is ignored, the sample is
   * stored as history at (receive time - ageSec), never as a fresh position (no position move, no zone signals / alerts, not broadcast).
   * A live packet omits it or sends true.
   */
  @IsOptional()
  @IsBoolean()
  timeValid?: boolean;

  /** A queued sample (up to 24 h old): never signals, never moves lastSeenAt back. Gateway only. */
  @IsOptional()
  @IsBoolean()
  backfill?: boolean;

  /** Wi-Fi collar: its gate discarded the previous automatic cue; this sample asks for it again at once (see TelemetryService, cue retry). */
  @IsOptional()
  @IsBoolean()
  cueRetry?: boolean;

  /** Accepted only while COLLAR_BATTERY_ENABLED=true (otherwise 400 like any unknown field). */
  @IsOptional()
  @IsInt()
  @Min(2500)
  @Max(4500)
  batteryMv?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  activity?: number;

  @IsOptional()
  @IsIn(['LYING', 'STANDING', 'WALKING', 'RUNNING'])
  motionState?: 'LYING' | 'STANDING' | 'WALKING' | 'RUNNING';

  /** Board / air temperature at the collar, NOT body temperature. */
  @IsOptional()
  @IsNumber()
  @Min(-40)
  @Max(85)
  temperatureC?: number;

  /**
   * Gateway only. true = the collar cannot track the fence closely right now (e.g. its daily GPS budget is spent). Read from LIVE packets only;
   * a queued (backfill) one is stored as history and never changes the current state. Always accepted (does not depend on a flag).
   */
  @IsOptional()
  @IsBoolean()
  protectionWeak?: boolean;

  /** Gateway only. A signal was given (or, in shadow mode, would have been given) since the last acknowledged packet. Kept in history only. */
  @IsOptional()
  @IsBoolean()
  signalled?: boolean;

  /** Config version the collar runs (its appliedConfigVersion); 0 = no fence installed. Drives `cfg.stale`. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(4294967295)
  cfgVersion?: number;

  /** The packet was produced during / after autonomous operation. Gateway only. */
  @IsOptional()
  @IsBoolean()
  autonomous?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => TelemetryEventInput)
  events?: TelemetryEventInput[];

  // ackCmd, ackCmdStatus, ackCfg, ackCfgStatus: see AckFieldsDto (gateway only).
}

/** One entry of `events`; declared separately so that the whitelist (F1) also covers nested fields. */
export class TelemetryEventInput implements TelemetryEventDto {
  @IsIn(['SIGNAL', 'ZONE'])
  type!: 'SIGNAL' | 'ZONE';

  @IsOptional()
  @IsIn(['SOUND', 'VIBRATION'])
  level?: 'SOUND' | 'VIBRATION';

  @IsOptional()
  @IsIn(['GREEN', 'YELLOW', 'ORANGE', 'RED', 'ESCAPE', 'UNKNOWN'])
  zone?: 'GREEN' | 'YELLOW' | 'ORANGE' | 'RED' | 'ESCAPE' | 'UNKNOWN';

  /** Seconds before the packet's reference time (see ageSec). */
  @IsInt()
  @Min(0)
  @Max(86400)
  ageSec!: number;
}
