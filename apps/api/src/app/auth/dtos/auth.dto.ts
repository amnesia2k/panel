import { IsOptional, IsString, Length, Matches } from 'class-validator';
import {
  CLAIM_TOKEN_MAX_LENGTH,
  PASSWORD_MAX_LENGTH,
  TOTP_CODE_MAX_LENGTH,
  USERNAME_PATTERN,
} from '../auth.constants';

/** POST /auth/login */
export class LoginDto {
  @IsString()
  @Length(1, 32)
  @Matches(USERNAME_PATTERN, { message: 'username must be a Linux user name' })
  username!: string;

  @IsString()
  @Length(1, PASSWORD_MAX_LENGTH)
  password!: string;

  /** Only needed until the panel is claimed. */
  @IsOptional()
  @IsString()
  @Length(1, CLAIM_TOKEN_MAX_LENGTH)
  claimToken?: string;

  /** The authenticator app's code or a recovery code, once two-step login is on. */
  @IsOptional()
  @IsString()
  @Length(1, TOTP_CODE_MAX_LENGTH)
  totpCode?: string;
}

/** POST /auth/reauth */
export class ReauthDto {
  @IsString()
  @Length(1, PASSWORD_MAX_LENGTH)
  password!: string;
}
