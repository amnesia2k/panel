import fastifyWebsocket from '@fastify/websocket';
import { Injectable } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { isSameOrigin } from '../../../common/auth/same-origin.util';
import { ErrorCodes } from '../../../common/exceptions/error-codes.enum';
import { SessionsService } from '../../auth/services/sessions.service';
import {
  LIVE_MAX_MESSAGE_BYTES,
  LIVE_SOCKET_PATH,
} from '../realtime.constants';
import {
  LiveConnectionsService,
  type LiveIdentity,
} from '../services/live-connections.service';

/**
 * The live socket's handshake: `GET <base>/api/v1/live` with an Upgrade.
 *
 * It is a plain Fastify route, not a Nest controller, because Nest's guards
 * don't run on upgrades. @fastify/websocket sends the upgrade through
 * Fastify's routing, so the IP allowlist hook and cookie parsing apply as on
 * any request; the session and Origin are checked here, in preValidation,
 * so a rejected client gets an HTTP 401/403 and never a socket.
 */
@Injectable()
export class LiveGateway {
  /** Who each accepted handshake belongs to, until the socket is handed over. */
  private readonly identities = new WeakMap<FastifyRequest, LiveIdentity>();

  constructor(
    private readonly sessions: SessionsService,
    private readonly connections: LiveConnectionsService,
  ) {}

  /** Adds the route. Call before the web app's catch-all route is added. */
  async register(app: NestFastifyApplication, basePath: string): Promise<void> {
    await app.register(fastifyWebsocket, {
      options: { maxPayload: LIVE_MAX_MESSAGE_BYTES },
    });
    const fastify = app.getHttpAdapter().getInstance();
    fastify.get(
      `${basePath}${LIVE_SOCKET_PATH}`,
      {
        websocket: true,
        preValidation: (request, reply) => this.authorize(request, reply),
      },
      (socket, request) => {
        const identity = this.identities.get(request);
        if (!identity) {
          // Unreachable: preValidation either stored one or replied.
          socket.close();
          return;
        }
        this.connections.accept(socket, identity);
      },
    );
  }

  /**
   * Browsers always send Origin on a WebSocket handshake and don't apply
   * CORS to it, so a missing or foreign Origin is refused: otherwise any
   * site could open the socket with the user's cookie (cross-site
   * WebSocket hijacking). SameSite=Strict on the cookie is a second layer.
   */
  async authorize(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const origin = request.headers.origin;
    if (!origin || !isSameOrigin(origin, request.host)) {
      return reject(
        reply,
        request,
        403,
        ErrorCodes.CSRF_REJECTED,
        'Cross-site connection blocked.',
      );
    }
    const session = await this.sessions.resolve(
      request.cookies[this.sessions.cookieName],
    );
    if (!session) {
      return reject(
        reply,
        request,
        401,
        ErrorCodes.UNAUTHORIZED,
        'Log in to continue.',
      );
    }
    this.identities.set(request, {
      sessionIdHash: session.idHash,
      username: session.username,
      role: session.role,
      helperTicket: session.helperTicket,
    });
  }
}

/** Same error shape as AppExceptionFilter: this route sits outside Nest. */
async function reject(
  reply: FastifyReply,
  request: FastifyRequest,
  statusCode: number,
  code: ErrorCodes,
  message: string,
): Promise<void> {
  await reply.code(statusCode).send({
    status: 'error',
    message,
    data: {
      statusCode,
      code,
      timestamp: new Date().toISOString(),
      path: request.url.split('?')[0],
    },
  });
}
