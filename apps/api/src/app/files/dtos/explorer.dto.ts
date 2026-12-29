import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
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
} from 'class-validator';
import { MAX_EDITOR_FILE_CHARS } from './files.dto';

/** Linux's PATH_MAX: no real path is longer. */
const MAX_PATH_LENGTH = 4096;
/** NAME_MAX, for one file name. */
const MAX_NAME_LENGTH = 255;
/** The helper's own cap on one listing page. */
const MAX_PAGE = 5000;
/** One upload chunk: 1 MiB, base64 (4/3 bigger) with room to spare. */
const MAX_CHUNK_CHARS = 1_500_000;
/** The helper caps uploads by config; this only keeps nonsense out. */
const MAX_UPLOAD_BYTES = 100 * 1024 ** 3;
/** Names one compress may pack. */
const MAX_COMPRESS_NAMES = 1000;
/** Every mode bit chmod sets: 07777. */
const MAX_PERM = 0o7777;

const ABSOLUTE = /^\//;
/** The helper's job, upload and download ids: random hex. */
const HEX_ID = /^[a-f0-9]{16,64}$/;
const SHA_PATTERN = /^(?:[a-f0-9]{64}|missing)$/;
/** An account or group name as useradd accepts it (or a number). */
const ACCOUNT_NAME = /^(?:[a-z_][a-z0-9_.-]{0,31}\$?|\d{1,10})$/;

const MODES = ['self', 'root'] as const;
export type ExplorerMode = (typeof MODES)[number];

/**
 * A path the explorer acts on. The helper is the real check (it resolves
 * links, applies the never-shown and protected lists and acts as the
 * account); this only keeps obvious garbage from reaching it.
 */
export class ExplorerPathDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_PATH_LENGTH)
  @Matches(ABSOLUTE, { message: 'path must be an absolute path' })
  path!: string;

  @IsOptional()
  @IsIn(MODES)
  mode: ExplorerMode = 'self';
}

/** GET /files/explorer/ls */
export class ExplorerListQueryDto extends ExplorerPathDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset: number = 0;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE)
  limit: number = 500;
}

/** GET /files/explorer/complete: the path typed so far, maybe ending in "/". */
export class ExplorerCompleteQueryDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_PATH_LENGTH)
  @Matches(ABSOLUTE, { message: 'path must be an absolute path' })
  path!: string;

  @IsOptional()
  @IsIn(MODES)
  mode: ExplorerMode = 'self';
}

/** GET /files/explorer/search */
export class ExplorerSearchQueryDto extends ExplorerPathDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_NAME_LENGTH)
  query!: string;
}

/** A typed confirmation (the file's name) for protected paths. */
export class ExplorerConfirmDto extends ExplorerPathDto {
  @IsOptional()
  @IsString()
  @MaxLength(MAX_PATH_LENGTH)
  confirm: string = '';
}

/** PUT /files/explorer/content */
export class ExplorerSaveDto extends ExplorerConfirmDto {
  /** The whole file; config files are full of markup-like text. */
  @IsString()
  @MaxLength(MAX_EDITOR_FILE_CHARS)
  fileContent!: string;

  @IsString()
  @Matches(SHA_PATTERN, { message: 'baseSha256 is not a file version' })
  baseSha256!: string;
}

/** POST /files/explorer/make */
export class ExplorerMakeDto extends ExplorerConfirmDto {
  @IsIn(['file', 'dir'])
  kind!: 'file' | 'dir';
}

/** POST /files/explorer/move and /copy */
export class ExplorerMoveDto {
  @IsString()
  @MaxLength(MAX_PATH_LENGTH)
  @Matches(ABSOLUTE, { message: 'from must be an absolute path' })
  from!: string;

  @IsString()
  @MaxLength(MAX_PATH_LENGTH)
  @Matches(ABSOLUTE, { message: 'to must be an absolute path' })
  to!: string;

  @IsOptional()
  @IsIn(MODES)
  mode: ExplorerMode = 'self';

  @IsOptional()
  @IsString()
  @MaxLength(MAX_PATH_LENGTH)
  confirm: string = '';
}

/** POST /files/explorer/chmod */
export class ExplorerChmodDto extends ExplorerConfirmDto {
  @IsInt()
  @Min(0)
  @Max(MAX_PERM)
  perm!: number;

  @IsOptional()
  @IsBoolean()
  recursive: boolean = false;
}

/** POST /files/explorer/chown (root only; the helper checks) */
export class ExplorerChownDto extends ExplorerConfirmDto {
  @IsString()
  @Matches(ACCOUNT_NAME, { message: 'owner is not an account name' })
  owner!: string;

  @IsOptional()
  @IsString()
  @Matches(/^(?:|[a-z_][a-z0-9_.-]{0,31}|\d{1,10})$/, {
    message: 'group is not a group name',
  })
  group: string = '';

  @IsOptional()
  @IsBoolean()
  recursive: boolean = false;
}

/** :id of a file job */
export class ExplorerJobParamDto {
  @IsString()
  @Matches(HEX_ID)
  id!: string;
}

/** POST /files/explorer/uploads */
export class ExplorerUploadStartDto {
  @IsString()
  @MaxLength(MAX_PATH_LENGTH)
  @Matches(ABSOLUTE, { message: 'dir must be an absolute path' })
  dir!: string;

  /** A file name, or a path inside dir for a folder upload (a/b/c.txt). */
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_PATH_LENGTH)
  name!: string;

  @IsInt()
  @Min(0)
  @Max(MAX_UPLOAD_BYTES)
  size!: number;

  @IsOptional()
  @IsIn(MODES)
  mode: ExplorerMode = 'self';

  @IsOptional()
  @IsBoolean()
  replace: boolean = false;
}

/** PUT /files/explorer/uploads/:id/chunks/:index */
export class ExplorerChunkParamDto extends ExplorerJobParamDto {
  @Type(() => Number)
  @IsInt()
  @Min(0)
  index!: number;
}

/** The chunk's bytes, base64. */
export class ExplorerChunkDto {
  @IsString()
  @MaxLength(MAX_CHUNK_CHARS)
  @Matches(/^[A-Za-z0-9+/]*={0,2}$/, { message: 'data must be base64' })
  data!: string;
}

/** POST /files/explorer/downloads */
export class ExplorerDownloadDto extends ExplorerPathDto {
  @IsOptional()
  @IsIn(['file', 'tar.gz', 'zip'])
  format: 'file' | 'tar.gz' | 'zip' = 'file';

  /** A multi-selection: these entries of the folder at path, in one archive. */
  @IsOptional()
  @IsString({ each: true })
  @MaxLength(MAX_NAME_LENGTH, { each: true })
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_COMPRESS_NAMES)
  names?: string[];
}

/** POST /files/explorer/compress */
export class ExplorerCompressDto {
  @IsString()
  @MaxLength(MAX_PATH_LENGTH)
  @Matches(ABSOLUTE, { message: 'dir must be an absolute path' })
  dir!: string;

  @IsString({ each: true })
  @MaxLength(MAX_NAME_LENGTH, { each: true })
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_COMPRESS_NAMES)
  names!: string[];

  @IsString()
  @MinLength(1)
  @MaxLength(MAX_NAME_LENGTH)
  name!: string;

  @IsIn(['tar.gz', 'zip'])
  format!: 'tar.gz' | 'zip';

  @IsOptional()
  @IsIn(MODES)
  mode: ExplorerMode = 'self';
}

/** POST /files/explorer/extract */
export class ExplorerExtractDto extends ExplorerPathDto {
  @IsString()
  @MaxLength(MAX_PATH_LENGTH)
  @Matches(ABSOLUTE, { message: 'dest must be an absolute path' })
  dest!: string;
}

/** POST /files/pins, DELETE /files/pins?path= */
export class FilePinDto {
  @IsString()
  @MaxLength(MAX_PATH_LENGTH)
  @Matches(ABSOLUTE, { message: 'path must be an absolute path' })
  path!: string;
}
