import { Inject, Injectable } from '@nestjs/common';
import type { ToolsListResult } from '@panel/protocol';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';

/**
 * The command-line tools the helper knows, detected live. Installing and
 * removing one are the tool and tool-remove recipes, through Setup.
 */
@Injectable()
export class ToolsService {
  constructor(@Inject(HELPER_RPC) private readonly helper: HelperRpc) {}

  async list(ticket: string): Promise<ToolsListResult> {
    try {
      return await this.helper.call('tools.list', {}, ticket);
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }
}
