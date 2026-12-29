import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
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
/** An OpenSSH private key: an RSA 4096 one is about 3.4 KB; the rest is room for comments. */
const MAX_SSH_KEY = 16 * 1024;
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

  // ─── SSH tunnel (through a jump host with a key) ─────────
  /** The jump host; '' or left out for a direct connection. */
  @IsOptional()
  @IsString()
  @MaxLength(253)
  sshHost?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(65535)
  sshPort?: number;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_IDENT)
  sshUser?: string;

  /** The private key, pasted. Left out on an edit: keep the saved one. Never sent back. */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_SSH_KEY)
  sshPrivateKey?: string;

  /** The key's passphrase, when it has one. Stored encrypted like the key. */
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  sshPassphrase?: string;

  /** The jump host's fingerprint the admin checked ("SHA256:…"), from Test connection. */
  @IsOptional()
  @IsString()
  @Matches(/^(?:SHA256:[A-Za-z0-9+/]{43})?$/, {
    message:
      'sshHostKey must be a SHA256: fingerprint, as Test connection shows it.',
  })
  sshHostKey?: string;

  /** On an edit: stop using the tunnel and forget its key. */
  @IsOptional()
  @IsBoolean()
  clearSsh?: boolean;
}

/** ?engine=&mode= for the panel's access account. */
export class AccessQueryDto {
  @IsIn(ACCESS_ENGINES)
  engine!: AccessEngine;

  @IsIn(['read', 'write'])
  mode!: 'read' | 'write';
}

/** POST /databases/access */
export class CreateAccessDto extends AccessQueryDto {
  /**
   * MongoDB, Redis, Valkey that ask for a login: the administrator,
   * typed now. Passed to the helper for this one call, never stored.
   */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  adminUser?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  adminPassword?: string;
}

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

  /** The connection's name, typed to confirm FLUSHDB or FLUSHALL. */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_PATH)
  confirm?: string;
}

const BASE64_REF = /^[A-Za-z0-9+/]+={0,2}$/;
/** A value typed into a key, field or member: well under the request size limit. */
const MAX_KV_VALUE_CHARS = 400_000;
/** Keys, fields or members named in one change. */
const MAX_KV_ITEMS = 500;
const KEY_CHANGE_KINDS = [
  'key.set',
  'key.expire',
  'key.rename',
  'key.delete',
  'key.hashSet',
  'key.hashDelete',
  'key.listPush',
  'key.listSet',
  'key.setAdd',
  'key.setRemove',
  'key.zsetAdd',
  'key.zsetRemove',
] as const;
export type KeyChangeKind = (typeof KEY_CHANGE_KINDS)[number];

/** 'keep', 'none' or a whole number of seconds. */
function IsKeyTtl(options?: ValidationOptions) {
  return (target: object, propertyName: string) => {
    registerDecorator({
      name: 'isKeyTtl',
      target: target.constructor,
      propertyName,
      options: {
        message: `${propertyName} must be "keep", "none" or a whole number of seconds`,
        ...options,
      },
      validator: {
        validate: (value: unknown) =>
          value === 'keep' ||
          value === 'none' ||
          (typeof value === 'number' && Number.isInteger(value) && value > 0),
      },
    });
  };
}

/**
 * POST /databases/connections/:id/kv/changes(/preview). Which fields a
 * kind needs is checked when the change is built (domain/key-change.ts);
 * here, only their types and sizes. Values are cellValue/cellValues, the
 * fields the XSS pipe lets hold markup (a cached HTML fragment is normal).
 */
export class KvChangeDto extends KvDatabaseDto {
  @IsIn(KEY_CHANGE_KINDS)
  kind!: KeyChangeKind;

  /** The key changed, as KvKey.ref; a new key's name in base64 too. */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_KEY_REF)
  @Matches(BASE64_REF, { message: 'ref must be the key in base64' })
  ref?: string;

  /** key.rename: the new name, in base64. */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_KEY_REF)
  @Matches(BASE64_REF, { message: 'newRef must be the key in base64' })
  newRef?: string;

  /** key.delete: the keys. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_KV_ITEMS)
  @IsString({ each: true })
  @MaxLength(MAX_KEY_REF, { each: true })
  @Matches(BASE64_REF, { each: true, message: 'refs must be keys in base64' })
  refs?: string[];

  /** The value: a string, a hash field's value, a list item, a sorted set member. */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_KV_VALUE_CHARS)
  cellValue?: string;

  /** Set members to add or remove, sorted set members to remove. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_KV_ITEMS)
  @IsString({ each: true })
  @MaxLength(MAX_KV_VALUE_CHARS, { each: true })
  cellValues?: string[];

  @IsOptional()
  @IsKeyTtl()
  ttl?: 'keep' | 'none' | number;

  /** key.hashSet: the field. */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_KEY_REF)
  field?: string;

  /** key.hashDelete: the fields. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_KV_ITEMS)
  @IsString({ each: true })
  @MaxLength(MAX_KEY_REF, { each: true })
  fields?: string[];

  /** key.listSet: the position (negative counts from the end). */
  @IsOptional()
  @IsInt()
  index?: number;

  /** key.zsetAdd: the member's score. */
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  score?: number;

  /** key.listPush: which end. */
  @IsOptional()
  @IsIn(['head', 'tail'])
  end?: 'head' | 'tail';

  @IsOptional()
  @IsString()
  @MaxLength(MAX_PATH)
  confirm?: string;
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

  /** The database's name, typed to confirm a pipeline with $out (it replaces a collection). */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_PATH)
  confirm?: string;
}

/** A document as Extended JSON: MongoDB's own limit is 16 MB, the request's 500 KB. */
const MAX_DOCUMENT_CHARS = 400_000;
/** An _id as canonical Extended JSON. */
const MAX_DOCUMENT_ID_CHARS = 4096;

/** POST /databases/connections/:id/documents/changes(/preview) */
export class DocChangeDto extends DocCollectionQueryDto {
  @IsIn(['document.replace', 'document.insert', 'document.delete'])
  kind!: 'document.replace' | 'document.insert' | 'document.delete';

  /** document.replace: the _id (DocItem.id). */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_DOCUMENT_ID_CHARS)
  documentId?: string;

  /** document.replace and document.insert: the whole document. */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_DOCUMENT_CHARS)
  documentJson?: string;

  /** document.delete: the documents, by _id. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MaxLength(MAX_DOCUMENT_ID_CHARS, { each: true })
  documentIds?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(MAX_PATH)
  confirm?: string;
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
