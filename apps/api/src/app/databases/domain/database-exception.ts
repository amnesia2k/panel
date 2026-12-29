import { HttpException, HttpStatus } from '@nestjs/common';
import { ErrorCodes } from '../../../common/exceptions/error-codes.enum';
import type { DatabaseError, DatabaseErrorKind } from './database-error';
import {
  DRIVER_PACKS,
  DriverPackError,
  DriverPackMissingError,
} from './driver-packs';

const CODES: Record<
  DatabaseErrorKind,
  { code: ErrorCodes; status: HttpStatus }
> = {
  wrong_password: {
    code: ErrorCodes.DATABASE_WRONG_PASSWORD,
    status: HttpStatus.BAD_REQUEST,
  },
  // Not 502: Cloudflare in front of the panel replaces 502 pages (see ProviderException).
  unreachable: {
    code: ErrorCodes.DATABASE_UNREACHABLE,
    status: HttpStatus.SERVICE_UNAVAILABLE,
  },
  tls_required: {
    code: ErrorCodes.DATABASE_TLS_REQUIRED,
    status: HttpStatus.BAD_REQUEST,
  },
  tls_unverified: {
    code: ErrorCodes.DATABASE_TLS_UNVERIFIED,
    status: HttpStatus.BAD_REQUEST,
  },
  database_missing: {
    code: ErrorCodes.DATABASE_MISSING,
    status: HttpStatus.BAD_REQUEST,
  },
  network_refused: {
    code: ErrorCodes.DATABASE_NETWORK_REFUSED,
    status: HttpStatus.BAD_REQUEST,
  },
  timeout: {
    code: ErrorCodes.DATABASE_TIMEOUT,
    status: HttpStatus.UNPROCESSABLE_ENTITY,
  },
  cancelled: {
    code: ErrorCodes.DATABASE_CANCELLED,
    status: HttpStatus.UNPROCESSABLE_ENTITY,
  },
  read_only: {
    code: ErrorCodes.DATABASE_READ_ONLY,
    status: HttpStatus.UNPROCESSABLE_ENTITY,
  },
  ssh_failed: {
    code: ErrorCodes.DATABASE_SSH_FAILED,
    status: HttpStatus.BAD_REQUEST,
  },
  ssh_host_key_changed: {
    code: ErrorCodes.DATABASE_SSH_HOST_KEY_CHANGED,
    status: HttpStatus.CONFLICT,
  },
  query_failed: {
    code: ErrorCodes.DATABASE_QUERY_FAILED,
    status: HttpStatus.UNPROCESSABLE_ENTITY,
  },
};

/** The HTTP error for a database failure: its plain message and a numeric code. */
export function databaseHttpException(
  error: DatabaseError,
  extra: Record<string, string> = {},
): HttpException {
  const { code, status } = CODES[error.kind];
  return new HttpException(
    { message: error.message, code, details: { kind: error.kind, ...extra } },
    status,
  );
}

/**
 * The HTTP error for a driver pack: missing (the page offers to install
 * it), refused (signature, checksum, a malformed pack) or unavailable.
 */
export function driverPackHttpException(
  error: DriverPackError | DriverPackMissingError,
): HttpException {
  if (error instanceof DriverPackMissingError) {
    return new HttpException(
      {
        message: error.message,
        code: ErrorCodes.DRIVER_PACK_REQUIRED,
        details: { pack: error.pack, label: DRIVER_PACKS[error.pack].label },
      },
      HttpStatus.CONFLICT,
    );
  }
  return new HttpException(
    {
      message: error.message,
      code:
        error.kind === 'refused'
          ? ErrorCodes.DRIVER_PACK_REFUSED
          : ErrorCodes.DRIVER_PACK_UNAVAILABLE,
    },
    // Not 502: Cloudflare in front of the panel replaces 502 pages.
    error.kind === 'refused'
      ? HttpStatus.UNPROCESSABLE_ENTITY
      : HttpStatus.SERVICE_UNAVAILABLE,
  );
}
