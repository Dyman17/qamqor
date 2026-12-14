import {
  ArrayMaxSize,
  IsArray,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';
import { IsGeoJsonPolygon } from '../polygon';

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

export class CreateGeofenceInputDto {
  @IsString()
  @IsNotEmpty({ message: 'Название пастбища обязательно' })
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @Matches(HEX_COLOR, { message: 'color: HEX-цвет вида #10B981' })
  color?: string;

  @IsGeoJsonPolygon()
  polygon!: {
    type: 'Polygon';
    coordinates: number[][][]; // [[[lng, lat], [lng, lat], ...]]
  };

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsUUID('all', { each: true })
  animalIds?: string[];

  /** Additive. Client-chosen id of THIS save: a repeat with the same id and the same content returns the first answer, not a second fence. */
  @IsOptional()
  @IsUUID('all')
  operationId?: string;
}

export class UpdateGeofenceInputDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @Matches(HEX_COLOR, { message: 'color: HEX-цвет вида #10B981' })
  color?: string;

  @IsOptional()
  @IsGeoJsonPolygon()
  polygon?: {
    type: 'Polygon';
    coordinates: number[][][];
  };

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsUUID('all', { each: true })
  animalIds?: string[];

  /** Additive. The `editToken` of the fence as the client last saw it: another state is refused with 409 and the current one. Absent = no check (old clients). */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  editToken?: string;

  /** Additive. Client-chosen id of THIS save (see CreateGeofenceInputDto.operationId). */
  @IsOptional()
  @IsUUID('all')
  operationId?: string;
}
