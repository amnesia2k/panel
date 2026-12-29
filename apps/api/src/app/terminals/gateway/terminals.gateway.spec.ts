import type { FastifyReply, FastifyRequest } from 'fastify';
import { ErrorCodes } from '../../../common/exceptions/error-codes.enum';
import { HelperRpcError } from '../../../common/helper/helper-rpc.errors';
import type { HelperStreamConnect } from '../../../common/helper/helper-rpc.interface';
import type { Session } from '../../auth/domain/session';
import type { SessionsService } from '../../auth/services/sessions.service';
import type { TerminalSocket } from '../domain/terminal-bridge';
import type { TerminalsService } from '../services/terminals.service';
import { TERMINAL_CLOSE } from '../terminals.constants';
import { closeFor, TerminalsGateway } from './terminals.gateway';

const COOKIE = 'panel_session';
const ID = 'a'.repeat(32);
const origin = { origin: 'https://panel.example:8443' };
const viewer = { idHash: 'h', role: 'viewer', helperTicket: 't' } as Session;

function request(
  headers: Record<string, string>,
  ticket?: string,
  id = ID,
): FastifyRequest {
  return {
    headers,
    host: 'panel.example:8443',
    url: `/p-1/api/v1/terminals/${id}/stream`,
    params: { id },
    query: ticket === undefined ? {} : { ticket },
    cookies: { [COOKIE]: 'c' },
  } as unknown as FastifyRequest;
}

function reply() {
  const sent: { statusCode?: number; body?: { data: { code: number } } } = {};
  const fake = {
    code(statusCode: number) {
      sent.statusCode = statusCode;
      return fake;
    },
    send(body: { data: { code: number } }) {
      sent.body = body;
      return Promise.resolve();
    },
  };
  return { fake: fake as unknown as FastifyReply, sent };
}

function gateway(
  options: {
    session?: Session;
    grant?: boolean;
    connect?: HelperStreamConnect;
  } = {},
) {
  const sessions = {
    cookieName: COOKIE,
    resolve: jest.fn().mockResolvedValue(options.session),
    isActive: jest.fn().mockReturnValue(true),
  } as unknown as SessionsService;
  const consumeTicket = jest
    .fn()
    .mockReturnValue(
      options.grant === false
        ? undefined
        : { sessionIdHash: 'h', terminalId: ID, resumeKey: 'k' },
    );
  const terminals = { consumeTicket } as unknown as TerminalsService;
  const connect = options.connect ?? jest.fn();
  return {
    gateway: new TerminalsGateway(sessions, terminals, connect),
    consumeTicket,
  };
}

describe('TerminalsGateway handshake', () => {
  it('accepts a session from the same origin with its ticket', async () => {
    const { fake, sent } = reply();
    const { gateway: g, consumeTicket } = gateway({ session: viewer });
    await g.authorize(request(origin, 'tk'), fake);
    expect(sent.statusCode).toBeUndefined();
    expect(consumeTicket).toHaveBeenCalledWith('tk', 'h', ID);
  });

  it('refuses a foreign origin before looking at anything else', async () => {
    const { fake, sent } = reply();
    await gateway({ session: viewer }).gateway.authorize(
      request({ origin: 'https://evil.example' }, 'tk'),
      fake,
    );
    expect(sent.statusCode).toBe(403);
    expect(sent.body?.data.code).toBe(ErrorCodes.CSRF_REJECTED);
  });

  it('refuses without a session', async () => {
    const { fake, sent } = reply();
    await gateway().gateway.authorize(request(origin, 'tk'), fake);
    expect(sent.statusCode).toBe(401);
  });

  it('refuses without a ticket, or with a spent one', async () => {
    const first = reply();
    await gateway({ session: viewer }).gateway.authorize(
      request(origin),
      first.fake,
    );
    expect(first.sent.statusCode).toBe(403);
    const second = reply();
    await gateway({ session: viewer, grant: false }).gateway.authorize(
      request(origin, 'used'),
      second.fake,
    );
    expect(second.sent.statusCode).toBe(403);
  });

  it('refuses an id that is not a terminal id', async () => {
    const { fake, sent } = reply();
    await gateway({ session: viewer }).gateway.authorize(
      request(origin, 'tk', '../etc'),
      fake,
    );
    expect(sent.statusCode).toBe(400);
  });
});

describe('TerminalsGateway accept', () => {
  it('closes the socket with the code the page acts on when the helper refuses', async () => {
    const connect = jest
      .fn()
      .mockRejectedValue(
        new HelperRpcError('not_found', 'That terminal has ended.'),
      );
    const { gateway: g } = gateway({
      connect: connect as unknown as HelperStreamConnect,
    });
    const socket = { on: jest.fn(), close: jest.fn() };
    await g.accept(socket as unknown as TerminalSocket, {
      session: viewer,
      terminalId: ID,
      resumeKey: 'k',
    });
    expect(connect).toHaveBeenCalledWith(
      'terminal.attach',
      { id: ID, resumeKey: 'k' },
      't',
    );
    expect(socket.close).toHaveBeenCalledWith(
      TERMINAL_CLOSE.notFound,
      expect.any(String),
    );
    expect(g.size).toBe(0);
  });
});

describe('closeFor', () => {
  it.each([
    ['not_found', TERMINAL_CLOSE.notFound],
    ['forbidden', TERMINAL_CLOSE.refused],
    ['unauthenticated', TERMINAL_CLOSE.sessionEnded],
    ['unreachable', TERMINAL_CLOSE.helperUnavailable],
  ] as const)('maps %s', (code, close) => {
    expect(closeFor(new HelperRpcError(code, 'x'))[0]).toBe(close);
  });

  it('keeps a reason within the 123 bytes a close frame allows', () => {
    const [, reason] = closeFor(
      new HelperRpcError('forbidden', 'é'.repeat(200)),
    );
    expect(Buffer.byteLength(reason)).toBeLessThanOrEqual(123);
  });
});
