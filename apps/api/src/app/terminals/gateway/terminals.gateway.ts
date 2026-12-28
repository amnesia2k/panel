import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { isSameOrigin } from '../../../common/auth/same-origin.util';
import { ErrorCodes } from '../../../common/exceptions/error-codes.enum';
import { HelperRpcError } from '../../../common/helper/helper-rpc.errors';
import {
  HELPER_STREAM_CONNECT,
  type HelperStreamConnect,
} from '../../../common/helper/helper-rpc.interface';
import type { Session } from '../../auth/domain/session';
import { SessionsService } from '../../auth/services/sessions.service';
import {
  TerminalBridge,
  type StreamEnd,
  type TerminalSocket,
} from '../domain/terminal-bridge';
import { TerminalsService } from '../services/terminals.service';
import {
  TERMINAL_CLOSE,
  TERMINAL_HOUSEKEEPING_MS,
  TERMINAL_ID_PATTERN,
  TERMINAL_MAX_STREAMS,
  TERMINAL_MAX_STREAMS_PER_SESSION,
  TERMINAL_SOCKET_PATH,
} from '../terminals.constants';

/** Who a handshake belongs to and what its ticket allows. */
export interface TerminalIdentity {
  session: Session;
  terminalId: string;
  resumeKey: string;
}

interface OpenStream {
  sessionIdHash: string;
  bridge?: TerminalBridge;
  socket: TerminalSocket;
}

/**
 * `GET <base>/api/v1/terminals/:id/stream?ticket=…` with an Upgrade: one
 * terminal's bytes (PLAN.md 5.12). The handshake checks Origin and the
 * session cookie as the live socket does, plus a one-time ticket from the
 * CSRF-protected POST that opened or reattached the terminal; a refused
 * client gets HTTP 401/403 and never a socket. The helper then checks the
 * terminal is this login's and the resume key is right.
 *
 * Needs @fastify/websocket registered first (LiveGateway.register does).
 */
@Injectable()
export class TerminalsGateway implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TerminalsGateway.name);
  private readonly identities = new WeakMap<FastifyRequest, TerminalIdentity>();
  private readonly streams = new Set<OpenStream>();
  private housekeeping?: NodeJS.Timeout;

  constructor(
    private readonly sessions: SessionsService,
    private readonly terminals: TerminalsService,
    @Inject(HELPER_STREAM_CONNECT)
    private readonly connect: HelperStreamConnect,
  ) {}

  onModuleInit(): void {
    this.housekeeping = setInterval(
      () => this.sweep(),
      TERMINAL_HOUSEKEEPING_MS,
    );
    this.housekeeping.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.housekeeping);
    for (const stream of this.streams) {
      // Detaches: the helper keeps each shell for 15 minutes, so the page
      // reattaches once the API is back.
      this.closeStream(stream, TERMINAL_CLOSE.goingAway, 'Panel is restarting');
    }
    this.streams.clear();
  }

  register(app: NestFastifyApplication, basePath: string): void {
    const fastify = app.getHttpAdapter().getInstance();
    fastify.get(
      `${basePath}${TERMINAL_SOCKET_PATH}`,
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
        void this.accept(socket, identity);
      },
    );
  }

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
    const id = (request.params as { id?: string }).id ?? '';
    if (!TERMINAL_ID_PATTERN.test(id)) {
      return reject(
        reply,
        request,
        400,
        ErrorCodes.VALIDATION_ERROR,
        'Unknown terminal.',
      );
    }
    const ticket = (request.query as { ticket?: unknown }).ticket;
    const grant =
      typeof ticket === 'string'
        ? this.terminals.consumeTicket(ticket, session.idHash, id)
        : undefined;
    if (!grant) {
      return reject(
        reply,
        request,
        403,
        ErrorCodes.CSRF_REJECTED,
        'That terminal link has expired. Reload the page.',
      );
    }
    this.identities.set(request, {
      session,
      terminalId: id,
      resumeKey: grant.resumeKey,
    });
  }

  /** Attaches to the helper's terminal and bridges until either side ends. */
  async accept(
    socket: TerminalSocket,
    identity: TerminalIdentity,
  ): Promise<void> {
    const { session, terminalId } = identity;
    const rejection = this.capacityProblem(session.idHash);
    if (rejection) {
      socket.close(TERMINAL_CLOSE.tryAgainLater, rejection);
      return;
    }
    const stream: OpenStream = { sessionIdHash: session.idHash, socket };
    this.streams.add(stream);
    let socketClosed = false;
    const forget = () => {
      socketClosed = true;
      this.streams.delete(stream);
    };
    socket.on('close', forget);
    socket.on('error', forget);

    let attached;
    try {
      attached = await this.connect(
        'terminal.attach',
        { id: terminalId, resumeKey: identity.resumeKey },
        session.helperTicket,
      );
    } catch (error: unknown) {
      const [code, reason] = closeFor(error);
      this.closeStream(stream, code, reason);
      return;
    }
    if (socketClosed) {
      // The tab went away while the helper answered: leave it detached.
      attached.socket.destroy();
      return;
    }
    const bridge = new TerminalBridge(socket, attached.socket, {
      resize: (cols, rows) =>
        this.terminals.resize(session.helperTicket, terminalId, cols, rows),
      touch: () => this.sessions.recordActivity(session.idHash),
      whyClosed: () => this.whyClosed(session.helperTicket, terminalId),
      now: () => Date.now(),
    });
    stream.bridge = bridge;
    bridge.start(attached.result.terminal, attached.result.replayBytes);
  }

  /** Pings every stream and closes the dead and the logged-out. */
  sweep(): void {
    for (const stream of this.streams) {
      if (!this.sessions.isActive(stream.sessionIdHash)) {
        this.closeStream(stream, TERMINAL_CLOSE.sessionEnded, 'Session ended');
        continue;
      }
      const bridge = stream.bridge;
      if (!bridge) continue;
      if (!bridge.isAlive) {
        bridge.stop(TERMINAL_CLOSE.goingAway, 'No answer');
        stream.socket.terminate();
        this.streams.delete(stream);
        continue;
      }
      bridge.isAlive = false;
      stream.socket.ping();
    }
  }

  /** How many streams are open (for tests and logs). */
  get size(): number {
    return this.streams.size;
  }

  private async whyClosed(
    helperTicket: string,
    id: string,
  ): Promise<StreamEnd> {
    try {
      return (await this.terminals.isOpen(helperTicket, id))
        ? 'takenOver'
        : 'ended';
    } catch (error: unknown) {
      // Logged out at the same moment: the terminal ended with the login.
      if (error instanceof HelperRpcError && error.code === 'unauthenticated') {
        return 'ended';
      }
      this.logger.warn(
        `terminal stream check failed: ${error instanceof Error ? error.name : 'unknown'}`,
      );
      return 'unknown';
    }
  }

  private capacityProblem(sessionIdHash: string): string | undefined {
    if (this.streams.size >= TERMINAL_MAX_STREAMS)
      return 'Too many terminals open';
    let forSession = 0;
    for (const stream of this.streams) {
      if (stream.sessionIdHash === sessionIdHash) forSession++;
    }
    return forSession >= TERMINAL_MAX_STREAMS_PER_SESSION
      ? 'Too many terminal tabs open'
      : undefined;
  }

  private closeStream(stream: OpenStream, code: number, reason: string): void {
    this.streams.delete(stream);
    if (stream.bridge) {
      stream.bridge.stop(code, reason);
      return;
    }
    stream.socket.close(code, reason);
  }
}

/** The close code and reason for a helper that refused to attach. */
export function closeFor(error: unknown): [number, string] {
  if (!(error instanceof HelperRpcError)) {
    return [TERMINAL_CLOSE.helperUnavailable, "The panel's helper failed"];
  }
  switch (error.code) {
    case 'not_found':
      return [TERMINAL_CLOSE.notFound, 'That terminal has ended'];
    case 'forbidden':
      return [TERMINAL_CLOSE.refused, shortReason(error.message)];
    case 'unauthenticated':
      return [TERMINAL_CLOSE.sessionEnded, 'Session ended'];
    case 'bad_request':
      return [TERMINAL_CLOSE.policy, shortReason(error.message)];
    default:
      return [
        TERMINAL_CLOSE.helperUnavailable,
        "The panel's helper isn't answering",
      ];
  }
}

/** A WebSocket close reason is at most 123 bytes of UTF-8. */
const CLOSE_REASON_MAX_BYTES = 123;

function shortReason(message: string): string {
  let text = message;
  while (Buffer.byteLength(text, 'utf8') > CLOSE_REASON_MAX_BYTES) {
    text = text.slice(0, -2);
  }
  return text;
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
