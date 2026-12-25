import { HttpException } from '@nestjs/common';
import { ErrorCodes } from '../../../common/exceptions/error-codes.enum';
import { HelperRpcError } from '../../../common/helper/helper-rpc.errors';
import { AuthService } from './auth.service';
import { LoginThrottleService } from './login-throttle.service';
import { SessionsService } from './sessions.service';
import { FakeHelper, memoryRepository, TEST_CONFIG } from './test-fakes';

const META = { remoteIp: '203.0.113.7', userAgent: 'jest' };

function setup() {
  const helper = new FakeHelper().on('auth.login', (p) => {
    if (p.username === 'alice' && p.password === 'right') {
      return {
        ticket: 'tk',
        user: 'alice',
        role: 'admin',
        expiresAt: '2099-01-01T00:00:00.000Z',
        setupOnly: false,
      };
    }
    throw new HelperRpcError('unauthenticated', 'Wrong username or password.');
  });
  const sessions = new SessionsService(memoryRepository(), helper, TEST_CONFIG);
  const throttle = new LoginThrottleService();
  return {
    helper,
    throttle,
    service: new AuthService(helper, sessions, throttle),
  };
}

async function errorCode(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error: unknown) {
    if (error instanceof HttpException) {
      return (error.getResponse() as { code: ErrorCodes }).code;
    }
    throw error;
  }
  throw new Error('expected a rejection');
}

describe('AuthService.login', () => {
  it('returns a session view without the helper ticket', async () => {
    const { service, helper } = setup();
    const outcome = await service.login(
      { username: 'alice', password: 'right' },
      META,
    );
    expect(outcome.view).toEqual({
      user: 'alice',
      role: 'admin',
      expiresAt: expect.any(String) as unknown,
      csrfToken: expect.any(String) as unknown,
      setupOnly: false,
    });
    expect(JSON.stringify(outcome.view)).not.toContain('tk');
    expect(helper.calls[0]?.params).toMatchObject({ remoteIp: '203.0.113.7' });
  });

  it('maps wrong credentials to INVALID_CREDENTIALS', async () => {
    const { service } = setup();
    await expect(
      errorCode(service.login({ username: 'alice', password: 'nope' }, META)),
    ).resolves.toBe(ErrorCodes.INVALID_CREDENTIALS);
  });

  it('backs off after repeated failures without calling the helper', async () => {
    const { service, helper } = setup();
    for (let i = 0; i < 6; i++) {
      await errorCode(
        service.login({ username: 'alice', password: 'nope' }, META),
      );
    }
    const before = helper.calls.length;
    await expect(
      errorCode(service.login({ username: 'alice', password: 'right' }, META)),
    ).resolves.toBe(ErrorCodes.RATE_LIMITED);
    expect(helper.calls.length).toBe(before);
  });

  it('maps root refusal and claim errors to their own codes', async () => {
    const { service, helper } = setup();
    helper.fail('auth.login', 'forbidden', "Root can't log in.");
    await expect(
      errorCode(service.login({ username: 'root', password: 'x' }, META)),
    ).resolves.toBe(ErrorCodes.LOGIN_NOT_ALLOWED);
    helper.fail('auth.login', 'claim_required');
    await expect(
      errorCode(service.login({ username: 'alice', password: 'x' }, META)),
    ).resolves.toBe(ErrorCodes.CLAIM_REQUIRED);
  });

  it('asks for the two-step code, counting only wrong codes as failures', async () => {
    const { service, helper, throttle } = setup();
    helper.fail('auth.login', 'totp_required', 'Enter the 6-digit code.');
    const failures = jest.spyOn(throttle, 'recordFailure');
    await expect(
      errorCode(service.login({ username: 'alice', password: 'x' }, META)),
    ).resolves.toBe(ErrorCodes.TOTP_REQUIRED);
    expect(failures).not.toHaveBeenCalled();
    await expect(
      errorCode(
        service.login(
          { username: 'alice', password: 'x', totpCode: '000000' },
          META,
        ),
      ),
    ).resolves.toBe(ErrorCodes.TOTP_REQUIRED);
    expect(failures).toHaveBeenCalledTimes(1);
    expect(helper.calls.at(-1)?.params).toMatchObject({ totpCode: '000000' });
  });

  it('reports an unreachable helper as a 503', async () => {
    const { service, helper } = setup();
    helper.fail('auth.login', 'unreachable');
    await expect(
      errorCode(service.login({ username: 'alice', password: 'x' }, META)),
    ).resolves.toBe(ErrorCodes.PROVIDER_UNAVAILABLE);
  });
});
