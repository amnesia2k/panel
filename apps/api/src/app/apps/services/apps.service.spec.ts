import { HttpException, HttpStatus } from '@nestjs/common';
import type { AppStatus } from '@panel/protocol';
import { ErrorCodes } from '../../../common/exceptions/error-codes.enum';
import { FakeHelper } from '../../auth/services/test-fakes';
import { AppsService } from './apps.service';

async function rejection(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (error: unknown) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('expected a rejection');
}

describe('AppsService', () => {
  it('passes the caller ticket and the app name to the helper', async () => {
    const helper = new FakeHelper()
      .on('apps.list', () => ({ apps: [] }))
      .on('apps.others', () => ({ apps: [] }))
      .on('apps.accounts', () => ({ accounts: [{ name: 'ola', admin: true }] }))
      .on('apps.control', () => ({ status: { running: true } as AppStatus }));
    const service = new AppsService(helper);

    await service.list('viewer-ticket');
    await service.others('viewer-ticket');
    await expect(service.accounts('admin-ticket')).resolves.toEqual({ accounts: [{ name: 'ola', admin: true }] });
    await service.control('admin-ticket', 'shop', 'restart');

    expect(helper.calls).toEqual([
      { method: 'apps.list', params: {}, ticket: 'viewer-ticket' },
      { method: 'apps.others', params: {}, ticket: 'viewer-ticket' },
      { method: 'apps.accounts', params: {}, ticket: 'admin-ticket' },
      {
        method: 'apps.control',
        params: { name: 'shop', action: 'restart' },
        ticket: 'admin-ticket',
      },
    ]);
  });

  it('sends a webhook without a ticket, with the raw body and headers', async () => {
    const helper = new FakeHelper().on('apps.webhook', () => ({
      started: true,
      message: 'Deploying',
      jobId: 'j1',
    }));
    const result = await new AppsService(helper).webhook('shop', {
      body: '{"ref":"refs/heads/main"}',
      signature: 'sha256=abc',
    });

    expect(result.started).toBe(true);
    expect(helper.calls[0]).toEqual({
      method: 'apps.webhook',
      params: {
        name: 'shop',
        body: '{"ref":"refs/heads/main"}',
        signature: 'sha256=abc',
        token: undefined,
      },
      ticket: undefined,
    });
  });

  it('asks for the password before showing the .env', async () => {
    const helper = new FakeHelper().fail('apps.envGet', 'reauth_required');
    const error = await rejection(new AppsService(helper).env('t', 'shop'));
    expect(error.getStatus()).toBe(HttpStatus.FORBIDDEN);
    expect((error.getResponse() as { code: ErrorCodes }).code).toBe(
      ErrorCodes.REAUTH_REQUIRED,
    );
  });
});
