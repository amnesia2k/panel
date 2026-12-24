import { IsString, Matches, MaxLength } from 'class-validator';

/** Linux's PATH_MAX: no real path is longer. */
const MAX_PATH_LENGTH = 4096;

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
