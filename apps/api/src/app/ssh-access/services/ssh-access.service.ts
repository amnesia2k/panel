import { Inject, Injectable } from '@nestjs/common';
import type {
  SshAccessResult,
  SshKeyLoginCheckParams,
  SshKeyLoginCheckResult,
  SshKeysResult,
} from '@panel/protocol';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';
import type { SshLoginCheckQueryDto } from '../dtos/ssh-access.dto';

/**
 * The helper's ssh.* reads. It lets anyone read their own account and an
 * admin any account (403/1004 otherwise), so no role check is repeated here.
 */
@Injectable()
export class SshAccessService {
  constructor(@Inject(HELPER_RPC) private readonly helper: HelperRpc) {}

  access(ticket: string): Promise<SshAccessResult> {
    return this.call(() => this.helper.call('ssh.access', {}, ticket));
  }

  keys(ticket: string, user: string): Promise<SshKeysResult> {
    return this.call(() => this.helper.call('ssh.keys', { user }, ticket));
  }

  loginCheck(
    ticket: string,
    query: SshLoginCheckQueryDto,
  ): Promise<SshKeyLoginCheckResult> {
    const params: SshKeyLoginCheckParams = {
      user: query.user,
      fingerprint: query.fingerprint,
    };
    if (query.since) params.since = query.since;
    return this.call(() =>
      this.helper.call('ssh.keyLoginCheck', params, ticket),
    );
  }

  private async call<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }
}
