import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * A service unit's name as systemd writes it, never starting with "-" so it
 * can't be read as an option. The helper checks it again.
 */
const UNIT_NAME_PATTERN = /^[A-Za-z0-9_@:.\\][A-Za-z0-9_@:.\\-]{0,250}\.service$/;

export const SERVICE_ACTIONS = [
  'start',
  'stop',
  'restart',
  'reload',
  'enable',
  'disable',
] as const;
export type ServiceAction = (typeof SERVICE_ACTIONS)[number];

/** :name in /services/:name */
export class ServiceNameParamDto {
  @IsString()
  @Matches(UNIT_NAME_PATTERN, { message: 'name is not a service name' })
  name!: string;
}

/** GET /services/:name?lines= */
export class ServiceDetailQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(10)
  @Max(1000)
  lines?: number;
}

/** POST /services/:name/control */
export class ControlServiceDto {
  @IsIn(SERVICE_ACTIONS)
  action!: ServiceAction;

  /** The name typed, for SSH, D-Bus and systemd's own units. */
  @IsOptional()
  @IsString()
  @MaxLength(256)
  confirm?: string;
}
