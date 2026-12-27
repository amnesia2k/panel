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
  ValidateIf,
  ValidateNested,
  registerDecorator,
  type ValidationOptions,
} from 'class-validator';
import {
  MAX_STATEMENT_TIMEOUT_MS,
  MIN_STATEMENT_TIMEOUT_MS,
  SUPPORTED_ENGINES,
  TLS_MODES,
  type SupportedEngine,
  type TlsMode,
} from '../databases.constants';
import { ACCESS_ENGINES, type AccessEngine } from '../domain/discovered';
import { FILTER_OPS, type FilterOp } from '../domain/rows-query';

/** Linux's PATH_MAX. */
const MAX_PATH = 4096;
/** A statement this long is a paste gone wrong; the body limit is 500 KB anyway. */
const MAX_SQL_CHARS = 400_000;
/** Identifiers in every supported engine are shorter (PostgreSQL 63, MySQL 64 bytes). */
const MAX_IDENT = 256;
/** A PEM chain of a few certificates. */
const MAX_CA_CERT = 32 * 1024;
/** A client-made id for a running query, so Cancel can find it. */
const QUERY_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** :id of a saved connection. */
export class ConnectionIdParamDto {
  @IsString()
  @Matches(/^[a-z0-9-]{8,64}$/)
  id!: string;
}

/** :id and :queryId for cancel. */
export class QueryIdParamDto extends ConnectionIdParamDto {
  @IsString()
  @Matches(QUERY_ID)
  queryId!: string;
}

/** :id and :savedId for a saved query. */
export class SavedQueryParamDto extends ConnectionIdParamDto {
  @IsString()
  @Matches(/^[a-z0-9-]{8,64}$/)
  savedId!: string;
}

/**
 * POST /databases/connections and /databases/connections/test. Either the
 * fields, or a pasted connectionString that fills them (the string itself
 * is never stored: it carries the password).
 */
export class SaveConnectionDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string;

  @IsIn(SUPPORTED_ENGINES)
  engine!: SupportedEngine;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  connectionString?: string;

  @IsOptional()
  @IsString()
  @MaxLength(253)
  host?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(65535)
  port?: number;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_PATH)
  socket?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_IDENT)
  database?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_IDENT)
  username?: string;

  /** Left out on an edit: keep the saved one. */
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  password?: string;

  /** On an edit: forget the saved password. */
  @IsOptional()
  @IsBoolean()
  clearPassword?: boolean;

  @IsOptional()
  @IsIn(TLS_MODES)
  tlsMode?: TlsMode;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_CA_CERT)
  caCert?: string;

  @IsOptional()
  @IsBoolean()
  readOnly?: boolean;

  @IsOptional()
  @IsBoolean()
  allowPrivate?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_PATH)
  sqlitePath?: string;

  @IsOptional()
  @IsInt()
  @Min(MIN_STATEMENT_TIMEOUT_MS)
  @Max(MAX_STATEMENT_TIMEOUT_MS)
  statementTimeoutMs?: number;

  /** MongoDB: the database the login is checked against (often admin). */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_IDENT)
  authSource?: string;
}

/** ?engine=&mode= for the panel's access account. */
export class AccessQueryDto {
  @IsIn(ACCESS_ENGINES)
  engine!: AccessEngine;

  @IsIn(['read', 'write'])
  mode!: 'read' | 'write';
}

/** POST /databases/access */
export class CreateAccessDto extends AccessQueryDto {}

/** ?database= for the tree. */
export class TreeQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(MAX_IDENT)
  database?: string;
}

/** ?database=&schema=&table= */
export class TableQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(MAX_IDENT)
  database?: string;

  @IsString()
  @MaxLength(MAX_IDENT)
  schema!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(MAX_IDENT)
  table!: string;
}

export class RowFilterDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_IDENT)
  column!: string;

  @IsIn(FILTER_OPS)
  op!: FilterOp;

  @IsOptional()
  @IsString()
  @MaxLength(10_000)
  filterText?: string;
}

/** POST /databases/connections/:id/rows */
export class RowsDto extends TableQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(MAX_IDENT)
  sort?: string;

  @IsOptional()
  @IsIn(['asc', 'desc'])
  dir?: 'asc' | 'desc';

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => RowFilterDto)
  filters?: RowFilterDto[];

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  cursor?: string;
}

/** POST /databases/connections/:id/query */
export class QueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(MAX_IDENT)
  database?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(MAX_SQL_CHARS)
  sql!: string;

  @IsOptional()
  @IsString()
  @Matches(QUERY_ID)
  queryId?: string;

  /**
   * Run outside a READ ONLY transaction. Needs a read-write connection,
   * an admin and the password within the last 5 minutes.
   */
  @IsOptional()
  @IsBoolean()
  allowWrites?: boolean;

  /**
   * The database's name, typed to confirm a destructive statement (DROP,
   * TRUNCATE, DELETE or UPDATE without WHERE).
   */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_PATH)
  confirm?: string;
}

/** POST /databases/connections/:id/explain */
export class ExplainDto {
  @IsOptional()
  @IsString()
  @MaxLength(MAX_IDENT)
  database?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(MAX_SQL_CHARS)
  sql!: string;
}

/** POST /databases/connections/:id/export: a statement, or a whole table. */
export class ExportDto {
  @IsIn(['csv', 'json'])
  format!: 'csv' | 'json';

  @IsOptional()
  @IsString()
  @MaxLength(MAX_IDENT)
  database?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_SQL_CHARS)
  sql?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_IDENT)
  schema?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_IDENT)
  table?: string;
}

/** POST /databases/connections/:id/saved-queries */
export class SaveQueryDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(MAX_SQL_CHARS)
  statement!: string;
}

/** POST /databases/sqlite: open a SQLite file the helper found. */
export class OpenSqliteDto {
  @IsString()
  @MinLength(2)
  @MaxLength(MAX_PATH)
  @Matches(/^\//, { message: 'path must be an absolute path' })
  path!: string;
}

/** Redis types the key browser can filter by (SCAN … TYPE). */
const KV_TYPES = [
  '',
  'string',
  'hash',
  'list',
  'set',
  'zset',
  'stream',
  'ReJSON-RL',
] as const;
/** A key is bytes; it travels as base64. Redis allows 512 MB keys, the panel a sane 64 KB. */
const MAX_KEY_REF = 90_000;

/** Which logical database (Redis 0–15; servers can have more). */
class KvDatabaseDto {
  @IsInt()
  @Min(0)
  @Max(1023)
  database!: number;
}

/** POST /databases/connections/:id/kv/scan */
export class KvScanDto extends KvDatabaseDto {
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  pattern?: string;

  @IsOptional()
  @IsIn(KV_TYPES)
  type?: (typeof KV_TYPES)[number];

  @IsOptional()
  @IsString()
  @Matches(/^\d{0,20}$/)
  cursor?: string;
}

/** POST /databases/connections/:id/kv/value */
export class KvValueDto extends KvDatabaseDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_KEY_REF)
  @Matches(/^[A-Za-z0-9+/]+={0,2}$/, {
    message: 'ref must be the key in base64',
  })
  ref!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  @Matches(/^[0-9-]*$/)
  cursor?: string;
}

/** POST /databases/connections/:id/kv/command: one console line. */
export class KvCommandDto extends KvDatabaseDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_SQL_CHARS)
  command!: string;

  /** Run a command that writes. Needs a read-write connection, an admin and a fresh password. */
  @IsOptional()
  @IsBoolean()
  allowWrites?: boolean;
}

/** ?database= for a document database's collections. */
export class DocTreeQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(MAX_IDENT)
  database?: string;
}

/** ?database=&collection= */
export class DocCollectionQueryDto extends DocTreeQueryDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_IDENT)
  collection!: string;
}

/** Extended JSON from the page: a filter, a sort, a projection, a pipeline. */
const MAX_JSON_CHARS = MAX_SQL_CHARS;

/** POST /databases/connections/:id/documents/find */
export class DocFindDto extends DocCollectionQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(MAX_JSON_CHARS)
  filter?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10_000)
  sort?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10_000)
  projection?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  cursor?: string;
}

/** POST /databases/connections/:id/documents/query */
export class DocQueryDto extends DocCollectionQueryDto {
  @IsIn(['find', 'aggregate', 'count'])
  operation!: 'find' | 'aggregate' | 'count';

  @IsString()
  @MaxLength(MAX_JSON_CHARS)
  body!: string;

  /** Allow a pipeline that writes ($out, $merge): read-write connection, admin, fresh password. */
  @IsOptional()
  @IsBoolean()
  allowWrites?: boolean;
}

/** A cell's value: text, a number, true/false, or null (SQL NULL). */
function IsCellValue(options?: ValidationOptions) {
  return (target: object, propertyName: string) => {
    registerDecorator({
      name: 'isCellValue',
      target: target.constructor,
      propertyName,
      options: {
        message: `${propertyName} must be text, a number, true/false or null`,
        ...options,
      },
      validator: {
        validate: (value: unknown) =>
          value === null ||
          typeof value === 'boolean' ||
          (typeof value === 'number' && Number.isFinite(value)) ||
          (typeof value === 'string' && value.length <= MAX_SQL_CHARS),
      },
    });
  };
}

/** One column and its value in a change. */
export class CellValueDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_IDENT)
  column!: string;

  /** Named cellValue so the XSS pipe lets a column hold HTML (it is bound, never rendered as HTML). */
  @ValidateIf((_, value) => value !== null)
  @IsCellValue()
  cellValue!: string | number | boolean | null;
}

/** One row's primary key, for a delete. */
export class RowKeyDto {
  @IsArray()
  @ArrayMaxSize(32)
  @ValidateNested({ each: true })
  @Type(() => CellValueDto)
  key!: CellValueDto[];
}

/** POST /databases/connections/:id/changes[/preview] (Phase 7.3). */
export class ChangeDto extends TableQueryDto {
  @IsIn(['row.update', 'row.insert', 'row.delete'])
  kind!: 'row.update' | 'row.insert' | 'row.delete';

  /** row.update: the row's whole primary key. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  @ValidateNested({ each: true })
  @Type(() => CellValueDto)
  key?: CellValueDto[];

  /** row.update and row.insert: the new values. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => CellValueDto)
  set?: CellValueDto[];

  /** row.delete: the rows, each by its primary key. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => RowKeyDto)
  rows?: RowKeyDto[];

  @IsOptional()
  @IsString()
  @MaxLength(MAX_PATH)
  confirm?: string;
}

/** POST /databases/connections/:id/dumps */
export class DumpStartDto {
  @IsOptional()
  @IsString()
  @MaxLength(MAX_IDENT)
  database?: string;
}

/** GET /databases/dumps/:dumpId */
export class DumpIdParamDto {
  @IsString()
  @Matches(/^[a-f0-9]{32}$/)
  dumpId!: string;
}
