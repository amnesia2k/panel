import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  SetMetadata,
  StreamableFile,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { map, Observable } from 'rxjs';

/**
 * Every success leaves the API as:
 *   { status: 'success', message, data, _links }
 *
 * Controllers only `return` the service result. Every handler declares its
 * message with @ResponseMessage('...') and, when the response has related
 * endpoints or actions, @Links(...).
 *
 * Ported from the playbook template (Express) to Fastify.
 */

export const RESPONSE_MESSAGE_KEY = 'response_message';
export const SKIP_ENVELOPE_KEY = 'skip_response_envelope';
export const LINKS_KEY = 'response_links';

export type LinkMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface Link {
  /** Path relative to the panel origin, e.g. /p-7f3a9c/api/v1/sites/... */
  href: string;
  method: LinkMethod;
  title?: string;
}

/** rel → link. Omit a rel (return undefined) when the action isn't allowed. */
export type Links = Record<string, Link>;

export type LinksFactory<T> = (
  data: T,
  request: FastifyRequest,
) => Record<string, Link | undefined | false>;

/** The human sentence returned with a success, e.g. 'Site created successfully'. */
export const ResponseMessage = (message: string) =>
  SetMetadata(RESPONSE_MESSAGE_KEY, message);

/** Related endpoints and allowed actions for this handler's response. */
export const Links = <T>(factory: LinksFactory<T>) =>
  SetMetadata(LINKS_KEY, factory);

/** Opt out of the envelope: file downloads, health probes, log streams. */
export const SkipResponseEnvelope = () => SetMetadata(SKIP_ENVELOPE_KEY, true);

export interface SuccessResponse<T> {
  status: 'success';
  message: string;
  data: T;
  _links: Links;
}

/** Cursor page: { items, nextCursor }. */
interface CursorPage {
  items: unknown[];
  nextCursor: string | null;
}

const isCursorPage = (data: unknown): data is CursorPage =>
  typeof data === 'object' &&
  data !== null &&
  'items' in data &&
  'nextCursor' in data;

/**
 * Relative hrefs on purpose: building absolute URLs from the Host header lets
 * a caller inject their own domain into our links.
 */
function withQuery(
  request: FastifyRequest,
  changes: Record<string, string>,
): string {
  const [path = '', search = ''] = request.url.split('?');
  const params = new URLSearchParams(search);
  for (const [key, value] of Object.entries(changes)) params.set(key, value);
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

function pageLinks(data: unknown, request: FastifyRequest): Links {
  if (isCursorPage(data) && data.nextCursor) {
    return {
      next: {
        href: withQuery(request, { cursor: data.nextCursor }),
        method: 'GET',
      },
    };
  }
  return {};
}

/** Wraps every successful handler result in the success envelope. */
@Injectable()
export class ResponseInterceptor<T> implements NestInterceptor<
  T,
  SuccessResponse<T> | T
> {
  constructor(private readonly reflector: Reflector) {}

  intercept(
    context: ExecutionContext,
    next: CallHandler<T>,
  ): Observable<SuccessResponse<T> | T> {
    const targets = [context.getHandler(), context.getClass()];
    const skip = this.reflector.getAllAndOverride<boolean>(
      SKIP_ENVELOPE_KEY,
      targets,
    );
    if (skip) return next.handle();

    const message =
      this.reflector.getAllAndOverride<string>(RESPONSE_MESSAGE_KEY, targets) ??
      'Request successful';
    const factory = this.reflector.get<LinksFactory<T> | undefined>(
      LINKS_KEY,
      context.getHandler(),
    );

    return next.handle().pipe(
      map((data) => {
        const http = context.switchToHttp();
        const reply = http.getResponse<FastifyReply>();
        const request = http.getRequest<FastifyRequest>();
        // Streams and empty responses pass through untouched.
        if (data instanceof StreamableFile) return data;
        if (reply.statusCode === 204 || reply.statusCode === 304) return data;

        // _links sit beside data, never inside it, so `data` stays exactly
        // what the service returned and clients parse one shape.
        const links: Links = {
          self: { href: request.url, method: request.method as LinkMethod },
          ...pageLinks(data, request),
        };
        if (factory && data !== null && data !== undefined) {
          for (const [rel, link] of Object.entries(factory(data, request))) {
            if (link) links[rel] = link;
          }
        }

        return { status: 'success', message, data, _links: links };
      }),
    );
  }
}
