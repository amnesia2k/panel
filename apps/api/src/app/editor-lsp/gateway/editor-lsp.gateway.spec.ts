import type { FastifyReply, FastifyRequest } from 'fastify';
import { ErrorCodes } from '../../../common/exceptions/error-codes.enum';
import type { Session } from '../../auth/domain/session';
import type { SessionsService } from '../../auth/services/sessions.service';
import type { EditorLspService } from '../services/editor-lsp.service';
import { EditorLspGateway } from './editor-lsp.gateway';

const COOKIE = 'panel_session';
const ID = 'a'.repeat(32);

function request(headers: Record<string, string>, id = ID, cookie = 'c'): FastifyRequest {
  return {
    headers,
    host: 'panel.example:8443',
    url: `/p-1/api/v1/editor/lsp/${id}/stream`,
    params: { id },
    cookies: { [COOKIE]: cookie },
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

function gateway(session?: Partial<Session>) {
  const sessions = {
    cookieName: COOKIE,
    resolve: jest.fn().mockResolvedValue(session),
  } as unknown as SessionsService;
  return new EditorLspGateway(sessions, {} as EditorLspService);
}

const admin = { idHash: 'h', role: 'admin', helperTicket: 't' } as Session;
const origin = { origin: 'https://panel.example:8443' };

describe('EditorLspGateway handshake', () => {
  it('accepts an admin from the same origin', async () => {
    const { fake, sent } = reply();
    await gateway(admin).authorize(request(origin), fake);
    expect(sent.statusCode).toBeUndefined();
  });

  it('refuses a foreign origin', async () => {
    const { fake, sent } = reply();
    await gateway(admin).authorize(request({ origin: 'https://evil.example' }), fake);
    expect(sent.statusCode).toBe(403);
    expect(sent.body?.data.code).toBe(ErrorCodes.CSRF_REJECTED);
  });

  it('refuses without a session', async () => {
    const { fake, sent } = reply();
    await gateway(undefined).authorize(request(origin), fake);
    expect(sent.statusCode).toBe(401);
  });

  it('refuses a viewer: the editor is for admins', async () => {
    const { fake, sent } = reply();
    await gateway({ ...admin, role: 'viewer' }).authorize(request(origin), fake);
    expect(sent.statusCode).toBe(403);
    expect(sent.body?.data.code).toBe(ErrorCodes.INSUFFICIENT_PERMISSIONS);
  });

  it('refuses an id that lsp.start never returned', async () => {
    const { fake, sent } = reply();
    await gateway(admin).authorize(request(origin, '../../etc'), fake);
    expect(sent.statusCode).toBe(400);
  });
});
