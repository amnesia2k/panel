import { HttpException, type ExecutionContext } from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import { CsrfGuard } from './csrf.guard';

function context(request: Record<string, unknown>): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

const session = { csrfToken: 'token-abc' } as RequestSession;
const guard = new CsrfGuard();

describe('CsrfGuard', () => {
  it('lets safe methods through', () => {
    expect(
      guard.canActivate(context({ method: 'GET', headers: {}, host: 'panel' })),
    ).toBe(true);
  });

  it('blocks a cross-site Origin even without a session (login CSRF)', () => {
    const request = {
      method: 'POST',
      headers: { origin: 'https://evil.example' },
      host: 'panel.example:8443',
    };
    expect(() => guard.canActivate(context(request))).toThrow(HttpException);
  });

  it('allows a same-origin login', () => {
    const request = {
      method: 'POST',
      headers: { origin: 'https://panel.example:8443' },
      host: 'panel.example:8443',
    };
    expect(guard.canActivate(context(request))).toBe(true);
  });

  it('requires the session token on mutating requests', () => {
    const base = { method: 'POST', host: 'panel', panelSession: session };
    expect(() => guard.canActivate(context({ ...base, headers: {} }))).toThrow(
      HttpException,
    );
    expect(() =>
      guard.canActivate(
        context({ ...base, headers: { 'x-csrf-token': 'wrong' } }),
      ),
    ).toThrow(HttpException);
    expect(
      guard.canActivate(
        context({ ...base, headers: { 'x-csrf-token': 'token-abc' } }),
      ),
    ).toBe(true);
  });
});
