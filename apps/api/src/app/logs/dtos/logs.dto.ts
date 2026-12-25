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

/** A unit name, with or without .service; never starting with "-". */
const UNIT_PATTERN = /^[A-Za-z0-9_@:.\\][A-Za-z0-9_@:.\\-]{0,250}$/;

export const JOURNAL_SINCE = ['15m', '1h', '6h', '24h', '7d', 'boot'] as const;
export type JournalSince = (typeof JOURNAL_SINCE)[number];

/** The most lines one request returns. */
const MAX_LINES = 5000;

/** GET /logs/journal */
export class JournalQueryDto {
  @IsOptional()
  @IsString()
  @Matches(UNIT_PATTERN, { message: 'unit is not a unit name' })
  unit?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(7)
  priority?: number;

  @IsOptional()
  @IsIn(JOURNAL_SINCE)
  since?: JournalSince;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_LINES)
  lines: number = 300;

  /** A cursor from an earlier answer, to follow. */
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  after?: string;
}

/** GET /logs/file */
export class LogFileQueryDto {
  @IsString()
  @MaxLength(4096)
  @Matches(/^\//, { message: 'path must be absolute' })
  path!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_LINES)
  lines: number = 300;
}
