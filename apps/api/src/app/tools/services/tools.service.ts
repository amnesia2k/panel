import { Inject, Injectable } from '@nestjs/common';
import type {
  ToolsConfigGetResult,
  ToolsConfigSetResult,
  ToolsListResult,
} from '@panel/protocol';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';

/**
 * The command-line tools the helper knows, detected live. Installing and
 * removing one are the tool and tool-remove recipes, through Setup. Their
 * config files are read and written by the helper as the account itself.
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

  async config(
    ticket: string,
    tool: string,
    user: string,
    path?: string,
  ): Promise<ToolsConfigGetResult> {
    try {
      return await this.helper.call(
        'tools.configGet',
        path ? { tool, user, path } : { tool, user },
        ticket,
      );
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }

  async saveConfig(
    ticket: string,
    file: {
      tool: string;
      user: string;
      path: string;
      content: string;
      baseSha256: string;
    },
  ): Promise<ToolsConfigSetResult> {
    try {
      return await this.helper.call('tools.configSet', file, ticket);
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }
}
