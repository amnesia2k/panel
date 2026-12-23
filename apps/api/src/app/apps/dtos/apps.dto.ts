import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  APP_NAME_PATTERN,
  DEFAULT_LOG_LINES,
  MAX_BRANCH_LENGTH,
  MAX_ENV_FILE_BYTES,
  MAX_LOG_LINES,
  MAX_REPO_LENGTH,
  MAX_TOKEN_LENGTH,
  USERNAME_PATTERN,
} from '../apps.constants';

const APP_NAME_MESSAGE = 'app must be 2 to 32 lower-case letters, digits and dashes';

/** :name in /apps/:name/... and /hooks/apps/:name */
export class AppNameParamDto {
  @IsString()
  @Matches(APP_NAME_PATTERN, { message: 'name is not an app name' })
  name!: string;
}

/** POST /git/host-key */
export class GitHostKeyDto {
  @IsString()
  @MaxLength(MAX_REPO_LENGTH)
  repo!: string;

  @IsString()
  @Matches(USERNAME_PATTERN, { message: 'user is not an account name' })
  user!: string;
}

/** POST /git/key */
export class GitKeyDto extends GitHostKeyDto {
  @IsString()
  @Matches(APP_NAME_PATTERN, { message: APP_NAME_MESSAGE })
  app!: string;

  /** Fingerprints the person confirmed, for a host the panel doesn't know. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  trust?: string[];
}

/** POST /git/access */
export class GitAccessDto extends GitHostKeyDto {
  @IsString()
  @Matches(APP_NAME_PATTERN, { message: APP_NAME_MESSAGE })
  app!: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_TOKEN_LENGTH)
  token?: string;
}

/** POST /apps/inspect */
export class InspectAppDto extends GitAccessDto {
  @IsString()
  @MaxLength(MAX_BRANCH_LENGTH)
  branch!: string;
}

/** GET /apps/:name/logs?lines=300 */
export class AppLogsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_LOG_LINES)
  lines: number = DEFAULT_LOG_LINES;
}

/** POST /apps/:name/control */
export class ControlAppDto {
  @IsIn(['start', 'stop', 'restart'])
  action!: 'start' | 'stop' | 'restart';
}

/** PUT /apps/:name/env */
export class SaveEnvDto {
  @IsString()
  @MaxLength(MAX_ENV_FILE_BYTES)
  envFile!: string;
}

/** POST /apps/:name/hook */
export class HookDto {
  @IsIn(['show', 'create', 'delete'])
  action!: 'show' | 'create' | 'delete';
}
