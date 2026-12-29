import { HttpException } from '@nestjs/common';
import type { TerminalInfo } from '@panel/protocol';
import type { RequestSession } from '../../../common/auth/request-session';
import { ErrorCodes } from '../../../common/exceptions/error-codes.enum';
import { HelperRpcError } from '../../../common/helper/helper-rpc.errors';
import { TerminalsService } from './terminals.service';

const ID = 'a'.repeat(32);
const TERMINAL = { id: ID, account: 'alice' } as TerminalInfo;
const session = {
  idHash: 'h',
  helperTicket: 't',
  role: 'viewer',
} as RequestSession;

function service(call: jest.Mock) {
  return new TerminalsService({ call, close: jest.fn() });
}

describe('TerminalsService', () => {
  it('opens through the helper with the browser address, and issues a ticket for this session', async () => {
    const call = jest
      .fn()
      .mockResolvedValue({ terminal: TERMINAL, resumeKey: 'rk' });
    const terminals = service(call);
    const opened = await terminals.open(
      session,
      { mode: 'self', cols: 80, rows: 24, dir: '/var/www' },
      '203.0.113.7',
    );
    expect(call).toHaveBeenCalledWith(
      'terminal.open',
      {
        mode: 'self',
        cols: 80,
        rows: 24,
        dir: '/var/www',
        remoteIp: '203.0.113.7',
      },
      't',
    );
    expect(opened.resumeKey).toBe('rk');
    expect(opened).not.toHaveProperty('notice');
    expect(terminals.consumeTicket(opened.ticket, 'other', ID)).toBeUndefined();
    const again = await terminals.open(
      session,
      { mode: 'self', cols: 80, rows: 24 },
      '::1',
    );
    expect(terminals.consumeTicket(again.ticket, 'h', ID)).toEqual({
      sessionIdHash: 'h',
      terminalId: ID,
      resumeKey: 'rk',
    });
  });

  it('passes the re-auth and two-step answers on as the page expects them', async () => {
    const reauth = service(
      jest.fn().mockRejectedValue(new HelperRpcError('reauth_required', 'x')),
    );
    await expect(
      reauth.open(session, { mode: 'root', cols: 80, rows: 24 }, '::1'),
    ).rejects.toMatchObject({
      response: { code: ErrorCodes.REAUTH_REQUIRED },
    });
    const totp = service(
      jest.fn().mockRejectedValue(new HelperRpcError('totp_required', 'x')),
    );
    await expect(
      totp.open(session, { mode: 'self', cols: 80, rows: 24 }, '::1'),
    ).rejects.toMatchObject({
      response: { code: ErrorCodes.TOTP_REQUIRED },
    });
  });

  it('reattaching a terminal that has ended is a 404, so the page forgets it', async () => {
    const terminals = service(jest.fn().mockResolvedValue({ terminals: [] }));
    await expect(terminals.attach(session, ID, 'rk')).rejects.toBeInstanceOf(
      HttpException,
    );
    await expect(terminals.attach(session, ID, 'rk')).rejects.toMatchObject({
      status: 404,
    });
  });

  it('reattaching a running terminal gives a ticket carrying the resume key', async () => {
    const terminals = service(
      jest.fn().mockResolvedValue({ terminals: [TERMINAL] }),
    );
    const { ticket } = await terminals.attach(session, ID, 'rk');
    expect(terminals.consumeTicket(ticket, 'h', ID)?.resumeKey).toBe('rk');
  });

  it('the overview is the status and this login’s terminals', async () => {
    const call = jest.fn((method: string) =>
      Promise.resolve(
        method === 'terminal.status'
          ? { enabled: true }
          : { terminals: [TERMINAL] },
      ),
    );
    await expect(service(call).overview(session)).resolves.toEqual({
      status: { enabled: true },
      terminals: [TERMINAL],
    });
  });
});
