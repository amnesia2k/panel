import { Inject, Injectable } from '@nestjs/common';
import type {
  AccountPasswordResult,
  TotpDisableResult,
  TotpEnrollConfirmResult,
  TotpEnrollStartResult,
  TotpStatusResult,
} from '@panel/protocol';
import type { RequestSession } from '../../../common/auth/request-session';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';
import { SessionsService } from './sessions.service';

/**
 * Settings › Your account: the password and two-step login. The helper does
 * the checking and the changing; this keeps the API's own session rows in
 * step with the tickets the helper ended.
 */
@Injectable()
export class AccountService {
  constructor(
    @Inject(HELPER_RPC) private readonly helper: HelperRpc,
    private readonly sessions: SessionsService,
  ) {}

  async changePassword(
    session: RequestSession,
    currentPassword: string,
    newPassword: string,
  ): Promise<AccountPasswordResult> {
    const result = await this.call(() =>
      this.helper.call(
        'account.passwordChange',
        { currentPassword, newPassword },
        session.helperTicket,
      ),
    );
    this.sessions.endAllFor(session.username, session.idHash);
    return result;
  }

  async setPassword(
    session: RequestSession,
    user: string,
    newPassword: string,
  ): Promise<AccountPasswordResult> {
    const result = await this.call(() =>
      this.helper.call(
        'account.passwordSet',
        { user, newPassword },
        session.helperTicket,
      ),
    );
    this.sessions.endAllFor(
      user,
      user === session.username ? session.idHash : undefined,
    );
    return result;
  }

  totpStatus(session: RequestSession): Promise<TotpStatusResult> {
    return this.call(() =>
      this.helper.call('totp.status', {}, session.helperTicket),
    );
  }

  startTotp(session: RequestSession): Promise<TotpEnrollStartResult> {
    return this.call(() =>
      this.helper.call('totp.enrollStart', {}, session.helperTicket),
    );
  }

  confirmTotp(
    session: RequestSession,
    code: string,
  ): Promise<TotpEnrollConfirmResult> {
    return this.call(() =>
      this.helper.call('totp.enrollConfirm', { code }, session.helperTicket),
    );
  }

  disableTotp(
    session: RequestSession,
    password: string,
    code: string,
  ): Promise<TotpDisableResult> {
    return this.call(() =>
      this.helper.call(
        'totp.disable',
        { password, code },
        session.helperTicket,
      ),
    );
  }

  async resetTotp(
    session: RequestSession,
    user: string,
  ): Promise<TotpDisableResult> {
    const result = await this.call(() =>
      this.helper.call('totp.reset', { user }, session.helperTicket),
    );
    if (result.disabled) {
      this.sessions.endAllFor(
        user,
        user === session.username ? session.idHash : undefined,
      );
    }
    return result;
  }

  private async call<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }
}
