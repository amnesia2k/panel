import { Body, Controller, Get, Header, Param, Post, Query } from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import {
  TsBucketQueryDto,
  TsChangeDto,
  TsLatestDto,
  TsMeasurementQueryDto,
  TsQueryDto,
} from '../dtos/database-models.dto';
import { ConnectionIdParamDto, QueryIdParamDto } from '../dtos/databases.dto';
import { DatabaseTimeSeriesService } from '../services/database-time-series.service';

/** Points are the user's data: never kept by the browser or a proxy. */
const NO_STORE = 'no-store';

/**
 * Time-series databases (InfluxDB 2), Phase 7.5. Anyone logged in may read
 * a saved connection; a query that writes, a write and a delete need a
 * read-write connection, an admin and a fresh password (checked by the
 * service).
 */
@Controller('databases/connections/:id/time-series')
export class DatabaseTimeSeriesController {
  constructor(private readonly timeSeries: DatabaseTimeSeriesService) {}

  @Get('buckets')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Buckets retrieved')
  buckets(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
  ) {
    return this.timeSeries.tree(session, params.id);
  }

  @Get('measurements')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Measurements retrieved')
  measurements(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Query() query: TsBucketQueryDto,
  ) {
    return this.timeSeries.measurements(session, params.id, query.bucket);
  }

  @Get('measurement')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Measurement retrieved')
  measurement(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Query() query: TsMeasurementQueryDto,
  ) {
    return this.timeSeries.measurement(
      session,
      params.id,
      query.bucket,
      query.measurement,
    );
  }

  @Post('latest')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Points retrieved')
  latest(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: TsLatestDto,
  ) {
    return this.timeSeries.latest(session, params.id, dto);
  }

  @Post('query')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Query ran')
  query(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: TsQueryDto,
  ) {
    return this.timeSeries.query(session, params.id, dto);
  }

  @Post('query/:queryId/cancel')
  @MinRole('viewer')
  @ResponseMessage('Cancel sent')
  cancel(@Param() params: QueryIdParamDto) {
    return this.timeSeries.cancel(params.id, params.queryId);
  }

  /** The exact request a write or delete will send. Admins only. */
  @Post('changes/preview')
  @MinRole('admin')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Change previewed')
  previewChange(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: TsChangeDto,
  ) {
    return this.timeSeries.previewChange(session, params.id, dto);
  }

  @Post('changes')
  @MinRole('admin')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Change saved')
  applyChange(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: TsChangeDto,
  ) {
    return this.timeSeries.applyChange(session, params.id, dto);
  }
}
