import { IsNotEmpty, IsNumber, IsOptional, IsString, Max, MaxLength, Min, IsInt } from 'class-validator';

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

  /** Lower bound of nextInterval for LoRa pings through this base (airtime budget). */
  @IsOptional() @IsInt() @Min(10) @Max(3600)
  minIntervalSec?: number;
}
