import { BadRequestException, NotFoundException } from '@nestjs/common';
import { HelperRpcError } from '../helper/helper-rpc.errors';
import { buildErrorResponse } from './app.exception-filter';
import { ErrorCodes } from './error-codes.enum';

describe('buildErrorResponse', () => {
  it('hides the message of an unexpected error behind a generic 500', () => {
    const response = buildErrorResponse(
      new Error('connect ECONNREFUSED /run/panel/helper.sock'),
      '/p/api/v1/health',
    );

    expect(response.statusCode).toBe(500);
    expect(response.code).toBe(ErrorCodes.UNEXPECTED_ERROR);
    expect(response.message).toBe('Internal server error');
  });

  it('translates a helper answer a service passed on untranslated', () => {
    const response = buildErrorResponse(
      new HelperRpcError('reauth_required', 'Confirm your password.'),
      '/p/api/v1/system/reboot',
    );

    expect(response.statusCode).toBe(403);
    expect(response.code).toBe(ErrorCodes.REAUTH_REQUIRED);
  });

  it('keeps the numeric code a handler chose', () => {
    const response = buildErrorResponse(
      new BadRequestException({
        message: 'Bad markup',
        code: ErrorCodes.INVALID_INPUT,
      }),
      '/x',
    );

    expect(response.code).toBe(ErrorCodes.INVALID_INPUT);
    expect(response.message).toBe('Bad markup');
  });

  it('derives a code from the status when the handler gave none', () => {
    expect(buildErrorResponse(new NotFoundException(), '/x').code).toBe(
      ErrorCodes.RESOURCE_NOT_FOUND,
    );
  });

  it('caps validation error lists', () => {
    const messages = Array.from(
      { length: 50 },
      (_, i) => `field ${i} is wrong`,
    );
    const response = buildErrorResponse(
      new BadRequestException(messages),
      '/x',
    );

    expect(response.message).toBe('Validation failed');
    expect(response.details?.validationErrors).toHaveLength(20);
  });
});
