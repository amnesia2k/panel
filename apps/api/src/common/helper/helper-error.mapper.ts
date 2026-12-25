import { HttpException, HttpStatus } from '@nestjs/common';
import { ErrorCodes } from '../exceptions/error-codes.enum';
import { ProviderException } from '../exceptions/provider.exception';
import { HelperRpcError, type HelperRpcErrorCode } from './helper-rpc.errors';

interface Mapping {
  status: HttpStatus;
  code: ErrorCodes;
  /** True when the helper's message is written for end users. */
  showHelperMessage: boolean;
  fallback: string;
}

const MAPPINGS: Partial<Record<HelperRpcErrorCode, Mapping>> = {
  unauthenticated: {
    status: HttpStatus.UNAUTHORIZED,
    code: ErrorCodes.UNAUTHORIZED,
    showHelperMessage: true,
    fallback: 'Log in to continue.',
  },
  forbidden: {
    status: HttpStatus.FORBIDDEN,
    code: ErrorCodes.INSUFFICIENT_PERMISSIONS,
    showHelperMessage: true,
    fallback: "You don't have permission to do that.",
  },
  reauth_required: {
    status: HttpStatus.FORBIDDEN,
    code: ErrorCodes.REAUTH_REQUIRED,
    showHelperMessage: true,
    fallback: 'Confirm your password to continue.',
  },
  claim_required: {
    status: HttpStatus.UNAUTHORIZED,
    code: ErrorCodes.CLAIM_REQUIRED,
    showHelperMessage: true,
    fallback: 'Enter the claim token the installer printed.',
  },
  totp_required: {
    status: HttpStatus.UNAUTHORIZED,
    code: ErrorCodes.TOTP_REQUIRED,
    showHelperMessage: true,
    fallback: 'Enter the 6-digit code from your authenticator app.',
  },
  rate_limited: {
    status: HttpStatus.TOO_MANY_REQUESTS,
    code: ErrorCodes.RATE_LIMITED,
    showHelperMessage: true,
    fallback: 'Too many attempts. Try again later.',
  },
  not_found: {
    status: HttpStatus.NOT_FOUND,
    code: ErrorCodes.RESOURCE_NOT_FOUND,
    showHelperMessage: true,
    fallback: 'Not found.',
  },
  conflict: {
    status: HttpStatus.CONFLICT,
    code: ErrorCodes.RESOURCE_CONFLICT,
    showHelperMessage: true,
    fallback: 'That clashes with the current state of the server.',
  },
  bad_request: {
    status: HttpStatus.BAD_REQUEST,
    code: ErrorCodes.VALIDATION_ERROR,
    showHelperMessage: true,
    fallback: 'Invalid request.',
  },
};

/**
 * Turns a failed helper call into the HTTP error the client sees. Helper
 * messages are only passed through for codes whose messages are written for
 * users; transport and internal failures become a generic 503.
 */
export function toHttpException(error: unknown): HttpException {
  if (!(error instanceof HelperRpcError)) {
    return new ProviderException(
      'helper',
      'The privileged helper failed.',
      ErrorCodes.PROVIDER_ERROR,
    );
  }
  if (error.code === 'unreachable') {
    return new ProviderException(
      'helper',
      "The privileged helper isn't running.",
      ErrorCodes.PROVIDER_UNAVAILABLE,
    );
  }
  if (error.code === 'timeout') {
    return new ProviderException(
      'helper',
      'The privileged helper timed out.',
      ErrorCodes.PROVIDER_TIMEOUT,
    );
  }
  const mapping = MAPPINGS[error.code];
  if (!mapping) {
    return new ProviderException(
      'helper',
      'The privileged helper failed.',
      ErrorCodes.PROVIDER_ERROR,
    );
  }
  return new HttpException(
    {
      message:
        mapping.showHelperMessage && error.message
          ? error.message
          : mapping.fallback,
      code: mapping.code,
    },
    mapping.status,
  );
}
