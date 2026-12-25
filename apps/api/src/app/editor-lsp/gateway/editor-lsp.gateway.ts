import { Injectable, Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import { isSameOrigin } from '../../../common/auth/same-origin.util';
import { ErrorCodes } from '../../../common/exceptions/error-codes.enum';
import type { Session } from '../../auth/domain/session';
import { SessionsService } from '../../auth/services/sessions.service';
import { LspBridge } from '../domain/lsp-bridge';
import {
  LSP_BACKPRESSURE_WAIT_MS,
  LSP_ID_PATTERN,
  LSP_MAX_BUFFERED_BYTES,
  LSP_MAX_STREAMS,
  LSP_MAX_STREAMS_PER_SESSION,
  LSP_RETRY_MS,
  LSP_SOCKET_PATH,
} from '../editor-lsp.constants';
import { EditorLspService } from '../services/editor-lsp.service';

/** Too many streams: the editor shows the server as off and may retry. */
const CLOSE_TRY_AGAIN_LATER = 1013;

interface StreamIdentity {
  session: Session;
  id: string;
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * `GET <base>/api/v1/editor/lsp/:id/stream` with an Upgrade: one language
 * server's messages to the browser. Same handshake rules as the live
 * socket (LiveGateway): same Origin, a live session, checked before the
 * upgrade so a refused client gets HTTP 401/403 and never a socket; plus
 * admin only, as for the editor. The helper also checks the server is this
 * person's.
 *
 * Needs @fastify/websocket registered first (LiveGateway.register does).
 */
@Injectable()
export class EditorLspGateway {
  private readonly logger = new Logger(EditorLspGateway.name);
  private readonly identities = new WeakMap<FastifyRequest, StreamIdentity>();
  private readonly open = new Map<string, number>();
  private total = 0;

  constructor(
    private readonly sessions: SessionsService,
    private readonly lsp: EditorLspService,
  ) {}

  register(app: NestFastifyApplication, basePath: string): void {
    const fastify = app.getHttpAdapter().getInstance();
    fastify.get(
      `${basePath}${LSP_SOCKET_PATH}`,
      {
        websocket: true,
        preValidation: (request, reply) => this.authorize(request, reply),
      },
      (socket, request) => {
        const identity = this.identities.get(request);
        if (!identity) {
          socket.close();
          return;
        }
        this.accept(socket, identity);
      },
    );
  }

  async authorize(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const origin = request.headers.origin;
    if (!origin || !isSameOrigin(origin, request.host)) {
      return reject(reply, request, 403, ErrorCodes.CSRF_REJECTED, 'Cross-site connection blocked.');
    }
    const session = await this.sessions.resolve(
      request.cookies[this.sessions.cookieName],
    );
    if (!session) {
      return reject(reply, request, 401, ErrorCodes.UNAUTHORIZED, 'Log in to continue.');
    }
    if (session.role !== 'admin') {
      return reject(reply, request, 403, ErrorCodes.INSUFFICIENT_PERMISSIONS, 'Only admins use the code editor.');
    }
    const id = (request.params as { id?: string }).id ?? '';
    if (!LSP_ID_PATTERN.test(id)) {
      return reject(reply, request, 400, ErrorCodes.VALIDATION_ERROR, 'Unknown language server.');
    }
    this.identities.set(request, { session, id });
  }

  /** Bridges an accepted socket to the helper until either side ends. */
  accept(socket: WebSocket, { session, id }: StreamIdentity): void {
    const forSession = this.open.get(session.idHash) ?? 0;
    if (this.total >= LSP_MAX_STREAMS || forSession >= LSP_MAX_STREAMS_PER_SESSION) {
      socket.close(CLOSE_TRY_AGAIN_LATER, 'Too many language servers open');
      return;
    }
    this.open.set(session.idHash, forSession + 1);
    this.total++;

    const connection = this.lsp.openConnection();
    const bridge = new LspBridge(socket, connection, session.helperTicket, id, {
      pollMs: this.lsp.pollMs(),
      maxBufferedBytes: LSP_MAX_BUFFERED_BYTES,
      backpressureWaitMs: LSP_BACKPRESSURE_WAIT_MS,
      retryMs: LSP_RETRY_MS,
      sleep,
    });
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      bridge.stop();
      connection.close();
      const left = (this.open.get(session.idHash) ?? 1) - 1;
      if (left > 0) this.open.set(session.idHash, left);
      else this.open.delete(session.idHash);
      this.total--;
      // The tab went away: stop its server now rather than when the helper
      // notices nobody polls any more.
      this.lsp.stop(session.helperTicket, id).catch(() => undefined);
    };
    socket.on('close', end);
    socket.on('error', end);
    // Upstream messages come over REST, so anything sent here is a mistake.
    socket.on('message', () => socket.close(1008, 'Send messages with POST'));
    bridge.run().then(end, (error: unknown) => {
      this.logger.warn(`language server stream failed: ${String(error)}`);
      end();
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
