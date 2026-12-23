import {
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  type RawBodyRequest,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Public } from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import {
  GITHUB_SIGNATURE_HEADER,
  GITLAB_TOKEN_HEADER,
  MAX_HOOK_HEADER_LENGTH,
} from '../apps.constants';
import { AppNameParamDto } from '../dtos/apps.dto';
import { AppsService } from '../services/apps.service';

/**
 * Where GitHub or GitLab reports a push. Public (the Git host has no
 * session); the helper checks the body's signature or the token against
 * the app's secret before anything happens. The raw body is passed on
 * untouched: a signature only matches the exact bytes that were signed.
 */
@Controller('hooks/apps')
export class WebhookController {
  constructor(private readonly apps: AppsService) {}

  @Public()
  @Post(':name')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Webhook received')
  receive(
    @Param() params: AppNameParamDto,
    @Req() request: RawBodyRequest<FastifyRequest>,
    @Headers(GITHUB_SIGNATURE_HEADER) signature?: string,
    @Headers(GITLAB_TOKEN_HEADER) token?: string,
  ) {
    const body = request.rawBody?.toString('utf8') ?? '';
    return this.apps.webhook(params.name, {
      body,
      signature: header(signature),
      token: header(token),
    });
  }
}

/** One header value of a sane size, or nothing. */
function header(value: string | undefined): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_HOOK_HEADER_LENGTH)
    return undefined;
  return value;
}
