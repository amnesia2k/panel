import { IsISO8601, IsOptional, Matches } from 'class-validator';

/**
 * The account name shape useradd accepts. The helper checks it again and
 * refuses root and service accounts.
 */
const USERNAME = /^[a-z_][a-z0-9_-]{0,31}$/;

/** "SHA256:" and 43 base64 characters, as ssh-keygen -lf prints it. */
const FINGERPRINT = /^SHA256:[A-Za-z0-9+/]{43}$/;

/** GET /ssh-access/keys?user= */
export class SshKeysQueryDto {
  @Matches(USERNAME, { message: 'user must be an account name' })
  user!: string;
}

/** GET /ssh-access/login-check?user=&fingerprint=&since= */
export class SshLoginCheckQueryDto {
  @Matches(USERNAME, { message: 'user must be an account name' })
  user!: string;

  @Matches(FINGERPRINT, { message: 'fingerprint must be a SHA256 key fingerprint' })
  fingerprint!: string;

  @IsOptional()
  @IsISO8601()
  since?: string;
}
