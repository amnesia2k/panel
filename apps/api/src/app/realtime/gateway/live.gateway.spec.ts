import type { FastifyReply, FastifyRequest } from 'fastify';
import { ErrorCodes } from '../../../common/exceptions/error-codes.enum';
import type { Session } from '../../auth/domain/session';
import type { SessionsService } from '../../auth/services/sessions.service';
import type { LiveConnectionsService } from '../services/live-connections.service';
import { LiveGateway } from './live.gateway';

const COOKIE = 'panel_session';

function request(
  headers: Record<string, string>,
  cookie?: string,
): FastifyRequest {
  return {
    headers,
    host: 'panel.example:8443',
    url: '/p-1/api/v1/live',
    cookies: cookie ? { [COOKIE]: cookie } : {},
  } as unknown as FastifyRequest;
}

/** Records what the gateway replied, if anything. */
function reply() {
  const sent: { statusCode?: number; body?: { data: { code: number } } } = {};
  const fake = {
    code(statusCode: number) {
      sent.statusCode = statusCode;
      return fake;
    },
    send(body: { data: { code: number } }) {
      sent.body = body;
      return Promise.resolve(fake);
    },
  };
  return { sent, reply: fake as unknown as FastifyReply };
}

function setup() {
  const resolve = jest.fn((cookie: string | undefined) =>
    Promise.resolve(
      cookie === 'good' ? ({ idHash: 'hash-1' } as Session) : undefined,
    ),
  );
  const sessions = {
    cookieName: COOKIE,
    resolve,
  } as unknown as SessionsService;
  const gateway = new LiveGateway(sessions, {} as LiveConnectionsService);
  return { gateway, resolve };
}

const SAME_ORIGIN = { origin: 'https://panel.example:8443' };

describe('LiveGateway handshake', () => {
  it('accepts a same-origin handshake with a live session', async () => {
    const { gateway } = setup();
    const { sent, reply: r } = reply();
    await gateway.authorize(request(SAME_ORIGIN, 'good'), r);
    expect(sent.statusCode).toBeUndefined();
  });

  it('refuses another site with 403, before looking at the session', async () => {
    const { gateway, resolve } = setup();
    const { sent, reply: r } = reply();
    await gateway.authorize(
      request({ origin: 'https://evil.example' }, 'good'),
      r,
    );
    expect(sent.statusCode).toBe(403);
    expect(sent.body?.data.code).toBe(ErrorCodes.CSRF_REJECTED);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('refuses a handshake without an Origin header', async () => {
    const { gateway } = setup();
    const { sent, reply: r } = reply();
    await gateway.authorize(request({}, 'good'), r);
    expect(sent.statusCode).toBe(403);
  });

  it('refuses a missing or expired session with 401', async () => {
    const { gateway } = setup();
    for (const cookie of [undefined, 'expired']) {
      const { sent, reply: r } = reply();
      await gateway.authorize(request(SAME_ORIGIN, cookie), r);
      expect(sent.statusCode).toBe(401);
      expect(sent.body?.data.code).toBe(ErrorCodes.UNAUTHORIZED);
    }
  });
});
