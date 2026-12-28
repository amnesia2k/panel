import { Inject, Injectable } from '@nestjs/common';
import type { RpcMethodName, RpcMethods } from '@panel/protocol';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';

/**
 * The file explorer (PLAN.md 5.11): the whole server, as the logged-in
 * account sees it over SSH, or as root with View as root on.
 *
 * A thin pass-through on purpose: every rule (who a call runs as, the
 * never-shown and secret lists, protected paths, typed confirmations, the
 * 15-minute root window, backups, nginx -t and sshd -t) lives in the helper,
 * so a bug or a compromised API can't skip one. The helper also writes the
 * audit log for each change, secret read and View as root switch.
 */
@Injectable()
export class ExplorerService {
  constructor(@Inject(HELPER_RPC) private readonly helper: HelperRpc) {}

  async call<M extends RpcMethodName>(
    method: M,
    params: RpcMethods[M]['params'],
    ticket: string,
  ): Promise<RpcMethods[M]['result']> {
    try {
      return await this.helper.call(method, params, ticket);
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }
}
