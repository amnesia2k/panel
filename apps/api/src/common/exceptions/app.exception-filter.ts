import {
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { toHttpException } from '../helper/helper-error.mapper';
import { HelperRpcError } from '../helper/helper-rpc.errors';
import { ErrorCodes } from './error-codes.enum';

/**
 * Every error leaves the API in one shape:
 *   { status: 'error', message, data: { statusCode, code, timestamp, path, details? } }
 *
 * Unknown errors become a generic 500 / 9999. Nothing from a non-HTTP error
 * (message, command output, helper internals) ever reaches the client.
 *
 * Ported from the playbook template (Express) to Fastify.
 */

export interface ErrorResponse {
  statusCode: number;
  code: ErrorCodes;
  message: string;
  timestamp: string;
  path: string;
  details?: Record<string, unknown>;
}

interface HttpExceptionBody {
  message: string | string[];
  code?: ErrorCodes;
  details?: Record<string, unknown>;
}

const MAX_VALIDATION_ERRORS = 20;
const MAX_VALIDATION_ERROR_LENGTH = 300;

const ERROR_CODE_VALUES: ReadonlySet<number> = new Set(
  Object.values(ErrorCodes).filter(
    (candidate): candidate is number => typeof candidate === 'number',
  ),
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isErrorCode(value: unknown): value is ErrorCodes {
  return typeof value === 'number' && ERROR_CODE_VALUES.has(value);
}

function parseBody(
  value: string | object,
  fallback: string,
): HttpExceptionBody {
  if (typeof value === 'string') return { message: value };
  if (!isRecord(value)) return { message: fallback };
  const rawMessage = value.message;
  const message =
    typeof rawMessage === 'string' ||
    (Array.isArray(rawMessage) &&
      rawMessage.every((item): item is string => typeof item === 'string'))
      ? rawMessage
      : fallback;
  return {
    message,
    ...(isErrorCode(value.code) ? { code: value.code } : {}),
    ...(isRecord(value.details) ? { details: value.details } : {}),
  };
}

function codeForStatus(status: number): ErrorCodes {
  switch (status) {
    case 400:
      return ErrorCodes.VALIDATION_ERROR;
    case 401:
      return ErrorCodes.UNAUTHORIZED;
    case 403:
      return ErrorCodes.INSUFFICIENT_PERMISSIONS;
    case 404:
      return ErrorCodes.RESOURCE_NOT_FOUND;
    case 409:
      return ErrorCodes.RESOURCE_CONFLICT;
    case 429:
      return ErrorCodes.RATE_LIMITED;
    default:
      return ErrorCodes.UNEXPECTED_ERROR;
  }
}

/** Builds the error body for any thrown value. Exported for tests. */
export function buildErrorResponse(
  exception: unknown,
  path: string,
): ErrorResponse {
  const timestamp = new Date().toISOString();
  // A helper answer a service forgot to translate still gets its meaning:
  // the restart button got "Internal server error" for the helper's
  // "confirm your password" (1006), so the password dialog never opened.
  if (exception instanceof HelperRpcError)
    exception = toHttpException(exception);
  if (!(exception instanceof HttpException)) {
    return {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      code: ErrorCodes.UNEXPECTED_ERROR,
      message: 'Internal server error',
      timestamp,
      path,
    };
  }

  const statusCode = exception.getStatus();
  const body = parseBody(exception.getResponse(), exception.message);
  const response: ErrorResponse = {
    statusCode,
    code: body.code ?? codeForStatus(statusCode),
    message: Array.isArray(body.message)
      ? 'Validation failed'
      : body.message || exception.message,
    timestamp,
    path,
    details: body.details,
  };

  // class-validator arrays: capped so a hostile payload can't bloat the reply.
  if (statusCode === 400 && Array.isArray(body.message)) {
    response.details = {
      validationErrors: body.message
        .slice(0, MAX_VALIDATION_ERRORS)
        .map((message) => message.slice(0, MAX_VALIDATION_ERROR_LENGTH)),
    };
  }
  return response;
}

/** Turns every exception into the one error envelope. */
@Catch()
export class AppExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(AppExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const reply = ctx.getResponse<FastifyReply>();
    const request = ctx.getRequest<FastifyRequest>();
    const errorResponse = buildErrorResponse(exception, request.url);

    if (!(exception instanceof HttpException)) {
      this.logger.error(
        JSON.stringify({
          event: 'unhandled_http_exception',
          path: request.url,
          exceptionName:
            exception instanceof Error ? exception.name : 'UnknownError',
        }),
        // Stack frames only: the first line repeats the message, which can
        // carry user data.
        exception instanceof Error
          ? exception.stack?.split('\n').slice(1).join('\n')
          : undefined,
      );
    }

    // Errors that know when to retry also say so in the standard header.
    const retryAfter = errorResponse.details?.retryAfterSeconds;
    if (
      typeof retryAfter === 'number' &&
      Number.isInteger(retryAfter) &&
      retryAfter > 0
    ) {
      void reply.header('Retry-After', String(retryAfter));
    }

    const { message, ...data } = errorResponse;
    void reply
      .status(errorResponse.statusCode)
      .send({ status: 'error', message, data });
  }
}
