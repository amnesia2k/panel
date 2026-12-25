import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsOptional,
  IsString,
  Length,
  Matches,
} from 'class-validator';
import {
  NEW_PASSWORD_MAX_LENGTH,
  NEW_PASSWORD_MIN_LENGTH,
  PASSWORD_MAX_LENGTH,
  TOTP_CODE_MAX_LENGTH,
} from '../auth.constants';

/** A Linux account name; the helper refuses root and service accounts. */
const ACCOUNT_PATTERN = /^[a-z_][a-z0-9_-]{0,31}$/;
/** A session's public id from GET /account/sessions. */
const SESSION_ID_PATTERN = /^[a-f0-9]{24}$/;
/** The 6 digits an authenticator app shows. */
const APP_CODE_PATTERN = /^\d{6}$/;

/** POST /account/password */
export class ChangePasswordDto {
  @IsString()
  @Length(1, PASSWORD_MAX_LENGTH)
  currentPassword!: string;

  @IsString()
  @Length(NEW_PASSWORD_MIN_LENGTH, NEW_PASSWORD_MAX_LENGTH)
  newPassword!: string;
}

/** POST /account/password/reset (admin) */
export class SetPasswordDto {
  @IsString()
  @Matches(ACCOUNT_PATTERN, { message: 'user is not an account name' })
  user!: string;

  @IsString()
  @Length(NEW_PASSWORD_MIN_LENGTH, NEW_PASSWORD_MAX_LENGTH)
  newPassword!: string;
}

/** POST /account/totp/confirm */
export class ConfirmTotpDto {
  @IsString()
  @Matches(APP_CODE_PATTERN, {
    message: 'code is the 6 digits your app shows',
  })
  code!: string;
}

/** POST /account/totp/disable */
export class DisableTotpDto {
  @IsString()
  @Length(1, PASSWORD_MAX_LENGTH)
  password!: string;

  /** An app code or a recovery code. */
  @IsString()
  @Length(6, TOTP_CODE_MAX_LENGTH)
  code!: string;
}

/** POST /account/totp/reset (admin) */
export class ResetTotpDto {
  @IsString()
  @Matches(ACCOUNT_PATTERN, { message: 'user is not an account name' })
  user!: string;
}

/** GET /account/sessions */
export class SessionsQueryDto {
  /** Admins only: every account's sessions. */
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  all?: boolean;
}

/** DELETE /account/sessions/:id */
export class SessionIdParamDto {
  @IsString()
  @Matches(SESSION_ID_PATTERN, { message: 'id is not a session id' })
  id!: string;
}
