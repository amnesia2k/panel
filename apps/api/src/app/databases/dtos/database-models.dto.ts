import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

/**
 * Requests for the search (Elasticsearch, OpenSearch) and time-series
 * (InfluxDB) screens, Phase 7.5.
 */

/** A pasted body or query this long is a mistake; the request limit is 500 KB anyway. */
const MAX_BODY_CHARS = 400_000;
/** Index, bucket and measurement names: Elasticsearch allows 255 bytes, InfluxDB less. */
const MAX_NAME = 512;
/** A client-made id for a running query, so Cancel can find it. */
const QUERY_ID = /^[A-Za-z0-9_-]{8,64}$/;
/** The longest look-back the latest-points view offers: a year. */
const MAX_RANGE_SECONDS = 366 * 24 * 3600;

// ─── Search ───────────────────────────────────────────────────────────

/** ?index= for one index's mapping. */
export class SearchIndexQueryDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_NAME)
  index!: string;
}

/** POST .../search/page: a page of documents, with the simple search box. */
export class SearchPageDto extends SearchIndexQueryDto {
  /** The simple search box's words (filterText: it may hold < or >). */
  @IsOptional()
  @IsString()
  @MaxLength(2_000)
  filterText?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  cursor?: string;
}

/** POST .../search/query: a _search body as JSON. */
export class SearchQueryDto extends SearchIndexQueryDto {
  @IsString()
  @MaxLength(MAX_BODY_CHARS)
  searchBody!: string;
}

export class SearchDocRefDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_NAME)
  id!: string;

  @IsString()
  @MaxLength(64)
  version!: string;
}

/** POST .../search/changes(/preview) */
export class SearchChangeDto extends SearchIndexQueryDto {
  @IsIn(['search.replace', 'search.insert', 'search.delete'])
  kind!: 'search.replace' | 'search.insert' | 'search.delete';

  /** search.replace: the document's id; search.insert: '' or the id to create. */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_NAME)
  documentId?: string;

  /** search.replace: SearchHit.version. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  version?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_BODY_CHARS)
  documentJson?: string;

  /** search.delete */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => SearchDocRefDto)
  documents?: SearchDocRefDto[];

  @IsOptional()
  @IsString()
  @MaxLength(MAX_NAME)
  confirm?: string;
}

// ─── Time series ──────────────────────────────────────────────────────

/** ?bucket= */
export class TsBucketQueryDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_NAME)
  bucket!: string;
}

/** ?bucket=&measurement= */
export class TsMeasurementQueryDto extends TsBucketQueryDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_NAME)
  measurement!: string;
}

/** POST .../time-series/latest */
export class TsLatestDto extends TsMeasurementQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(60)
  @Max(MAX_RANGE_SECONDS)
  rangeSeconds!: number;
}

/** POST .../time-series/query */
export class TsQueryDto {
  @IsIn(['flux', 'influxql'])
  language!: 'flux' | 'influxql';

  /** Flux or InfluxQL (statement: Flux compares with < and >). */
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_BODY_CHARS)
  statement!: string;

  /** InfluxQL's database; ignored by Flux, which names its bucket in the text. */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_NAME)
  bucket?: string;

  /** Let a query write (to(), SELECT INTO, DROP): read-write connection, admin, fresh password. */
  @IsOptional()
  @IsBoolean()
  allowWrites?: boolean;

  /** The bucket's name, typed to confirm InfluxQL that drops or deletes. */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_NAME)
  confirm?: string;

  @IsOptional()
  @IsString()
  @Matches(QUERY_ID)
  queryId?: string;
}

/** POST .../time-series/changes(/preview) */
export class TsChangeDto extends TsBucketQueryDto {
  @IsIn(['points.write', 'points.delete'])
  kind!: 'points.write' | 'points.delete';

  /** points.write: line protocol (a string field may hold any text). */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_BODY_CHARS)
  lineProtocol?: string;

  @IsOptional()
  @IsIn(['ns', 'us', 'ms', 's'])
  precision?: 'ns' | 'us' | 'ms' | 's';

  /** points.delete: RFC 3339 times and InfluxDB's predicate. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  start?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  stop?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2_000)
  predicate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_NAME)
  confirm?: string;
}
