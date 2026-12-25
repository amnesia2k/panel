import { IsIn, IsString, Matches, MaxLength, MinLength } from 'class-validator';

/** Linux's PATH_MAX: no real path is longer. */
const MAX_PATH_LENGTH = 4096;

/** The largest file the editor saves; the helper checks the same. */
export const MAX_EDITOR_FILE_CHARS = 1024 * 1024;

/** A sha256 from files.read, or "missing" for a file not created yet. */
const SHA_PATTERN = /^(?:[a-f0-9]{64}|missing)$/;

/**
 * ?dir=&path= for /files and /files/content. The helper is the real check
 * (only folders the Apps page shows, never outside them); this only keeps
 * obvious garbage from reaching it.
 */
export class FilePathQueryDto {
  @IsString()
  @MaxLength(MAX_PATH_LENGTH)
  @Matches(/^\//, { message: 'dir must be an absolute path' })
  dir!: string;

  @IsString()
  @MaxLength(MAX_PATH_LENGTH)
  path: string = '';
}

/** ?dir= for /files/git. */
export class FileDirQueryDto {
  @IsString()
  @MaxLength(MAX_PATH_LENGTH)
  @Matches(/^\//, { message: 'dir must be an absolute path' })
  dir!: string;
}

/** ?dir=&path= naming one file or folder to change. */
export class FileTargetQueryDto extends FileDirQueryDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_PATH_LENGTH)
  path!: string;
}

/** PUT /files/content */
export class SaveFileDto extends FileTargetQueryDto {
  /** The whole file; source code is full of markup (TSX, HTML). */
  @IsString()
  @MaxLength(MAX_EDITOR_FILE_CHARS)
  fileContent!: string;

  @IsString()
  @Matches(SHA_PATTERN, { message: 'baseSha256 is not a file version' })
  baseSha256!: string;
}

/** POST /files */
export class CreateFileDto extends FileTargetQueryDto {
  @IsIn(['file', 'dir'])
  kind!: 'file' | 'dir';
}

/** POST /files/rename */
export class RenameFileDto extends FileDirQueryDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_PATH_LENGTH)
  from!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(MAX_PATH_LENGTH)
  to!: string;
}
