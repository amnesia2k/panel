import { Inject, Injectable } from '@nestjs/common';
import type { SystemUpdatesResult } from '@panel/protocol';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';
import { SERVER_UPDATES_CACHE_MS } from '../monitoring.constants';

/**
 * The server's pending package updates, for the top bar and Settings ›
 * Server updates. The helper simulates `apt-get upgrade` on the lists
 * already there (never running apt-get update for this); every open tab
 * asks, so the answer is kept briefly here too.
 */
@Injectable()
export class ServerUpdatesService {
  private cached?: { at: number; value: SystemUpdatesResult };

  constructor(@Inject(HELPER_RPC) private readonly helper: HelperRpc) {}

  async pending(ticket: string, now = Date.now()): Promise<SystemUpdatesResult> {
    if (this.cached && now - this.cached.at < SERVER_UPDATES_CACHE_MS)
      return this.cached.value;
    try {
      const value = await this.helper.call('system.updates', {}, ticket);
      this.cached = { at: now, value };
      return value;
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }
}
