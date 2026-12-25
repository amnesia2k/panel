/** Same limits the API's DTOs enforce. */
export const USERNAME_MAX_LENGTH = 32;
export const PASSWORD_MAX_LENGTH = 1024;
export const CLAIM_TOKEN_MAX_LENGTH = 128;
/** A 6-digit code or a recovery code, with room for spaces. */
export const TOTP_CODE_MAX_LENGTH = 32;
/** Debian's NAME_REGEX, as the API and helper use. */
export const USERNAME_PATTERN = /^[a-z_][a-z0-9_-]{0,30}\$?$/;

export const ROLES = ["viewer", "admin"] as const;
export type Role = (typeof ROLES)[number];
