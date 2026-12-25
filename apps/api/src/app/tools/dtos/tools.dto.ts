import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

/** A tool id from the helper's catalog: vim, neovim, git. */
const TOOL_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
/** A Linux account name; the helper refuses root and system accounts. */
const ACCOUNT_PATTERN = /^[a-z_][a-z0-9_-]{0,31}$/;
/** A path relative to the account's home; the helper checks it is the tool's. */
const MAX_CONFIG_PATH_LENGTH = 255;
/** The helper's limit for one config file (MaxConfigBytes). */
export const MAX_CONFIG_FILE_BYTES = 256 * 1024;
/** A sha256 in hex, or "missing" for a file that doesn't exist yet. */
const SHA_PATTERN = /^(?:[a-f0-9]{64}|missing)$/;

/** GET /tools/config */
export class ToolConfigQueryDto {
  @IsString()
  @Matches(TOOL_ID_PATTERN, { message: 'tool is not a tool id' })
  tool!: string;

  @IsString()
  @Matches(ACCOUNT_PATTERN, { message: 'user is not an account name' })
  user!: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_CONFIG_PATH_LENGTH)
  path?: string;
}

/** PUT /tools/config */
export class SaveToolConfigDto {
  @IsString()
  @Matches(TOOL_ID_PATTERN, { message: 'tool is not a tool id' })
  tool!: string;

  @IsString()
  @Matches(ACCOUNT_PATTERN, { message: 'user is not an account name' })
  user!: string;

  @IsString()
  @MaxLength(MAX_CONFIG_PATH_LENGTH)
  path!: string;

  /** The whole file. Vim and Neovim configs are full of <leader> and <CR>. */
  @IsString()
  @MaxLength(MAX_CONFIG_FILE_BYTES)
  configFile!: string;

  @IsString()
  @Matches(SHA_PATTERN, { message: 'baseSha256 is not a file version' })
  baseSha256!: string;
}
