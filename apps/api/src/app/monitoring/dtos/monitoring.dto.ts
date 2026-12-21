import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import {
  HISTORY_RANGE_NAMES,
  PROCESS_LIMIT_DEFAULT,
  PROCESS_LIMIT_MAX,
  PROCESS_SORTS,
  type HistoryRange,
  type ProcessSort,
} from '../monitoring.constants';

/** GET /metrics/history?range=1h */
export class MetricHistoryQueryDto {
  @IsOptional()
  @IsIn(HISTORY_RANGE_NAMES)
  range: HistoryRange = '1h';
}

/** GET /processes?sort=cpu&limit=15 */
export class ProcessesQueryDto {
  @IsOptional()
  @IsIn(PROCESS_SORTS)
  sort: ProcessSort = 'cpu';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PROCESS_LIMIT_MAX)
  limit: number = PROCESS_LIMIT_DEFAULT;
}
