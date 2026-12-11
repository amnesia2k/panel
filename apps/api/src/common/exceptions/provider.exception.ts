import { HttpException, HttpStatus } from '@nestjs/common';
import { ErrorCodes } from './error-codes.enum';

/**
 * An upstream provider (mail, AI, payments, storage...) failed. Every adapter
 * maps its vendor errors into this, so raw SDK errors (which can carry keys or
 * token-bearing URLs) never reach the client or the logs.
 *
 * Reported as 503 rather than 502: Cloudflare in front of the API replaces
 * origin 502 responses with its own non-JSON page, which hides the envelope.
 */
export class ProviderException extends HttpException {
  constructor(
    providerName: string,
    message: string,
    code: ErrorCodes = ErrorCodes.PROVIDER_ERROR,
    details?: Record<string, unknown>,
  ) {
    super(
      {
        message: `[${providerName}] ${message}`,
        code,
        details: { provider: providerName, ...details },
      },
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }
}
