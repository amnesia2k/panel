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
} from 'class-validator';
import {
  TOTP_CODE_MAX_LENGTH,
  USERNAME_PATTERN,
} from '../../auth/auth.constants';
import { TERMINAL_ID_PATTERN } from '../terminals.constants';

/** Linux's PATH_MAX: no real path is longer. */
const MAX_PATH_LENGTH = 4096;
/** The helper's limits on a terminal's size (protocol TerminalOpenParams). */
const MAX_COLS = 1000;
const MAX_ROWS = 500;
/** What the helper's resume keys look like is its business; this bounds them. */
const MAX_RESUME_KEY_LENGTH = 128;
/** Matches the helper's settings: a longer list is a job for a group. */
const MAX_ACCOUNTS = 64;
/** The panel session ends after 30 idle minutes, so a terminal can't idle longer. */
const MIN_IDLE_MINUTES = 5;
const MAX_IDLE_MINUTES = 30;

export const TERMINAL_MODES = ['self', 'root'] as const;

/** POST /terminals: start a shell. */
export class OpenTerminalDto {
  @IsIn(TERMINAL_MODES)
  mode!: (typeof TERMINAL_MODES)[number];

  /** "Open terminal here": the start folder, never typed into the shell. */
  @IsOptional()
  @IsString()
  @MaxLength(MAX_PATH_LENGTH)
  @Matches(/^\//, { message: 'dir must be an absolute path' })
  dir?: string;

  @IsOptional()
  @IsBoolean()
  home?: boolean;

  @IsInt()
  @Min(2)
  @Max(MAX_COLS)
  cols!: number;

  @IsInt()
  @Min(1)
  @Max(MAX_ROWS)
  rows!: number;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(TOTP_CODE_MAX_LENGTH)
  totpCode?: string;
}

/** POST /terminals/:id/attach: a ticket to reattach (reload, dropped link). */
export class AttachTerminalDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_RESUME_KEY_LENGTH)
  resumeKey!: string;
}

/** :id in /terminals/:id/... */
export class TerminalIdParamDto {
  @Matches(TERMINAL_ID_PATTERN, {
    message: 'id must be what opening the terminal returned',
  })
  id!: string;
}

/** PUT /terminals/settings: Settings › Access › Browser terminal. */
export class TerminalSettingsDto {
  @IsBoolean()
  enabled!: boolean;

  @IsBoolean()
  admins!: boolean;

  @IsArray()
  @ArrayMaxSize(MAX_ACCOUNTS)
  @IsString({ each: true })
  @Matches(USERNAME_PATTERN, {
    each: true,
    message: 'each account must be a Linux user name, like alice',
  })
  accounts!: string[];

  @IsInt()
  @Min(MIN_IDLE_MINUTES)
  @Max(MAX_IDLE_MINUTES)
  idleMinutes!: number;

  @IsBoolean()
  recording!: boolean;
}
