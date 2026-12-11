import { Inject, Injectable } from '@nestjs/common';
import {
  HELPER_RPC,
  type HelperRpc,
} from './common/helper/helper-rpc.interface';
import { APP_VERSION } from './config/app.constants';

/** What the health endpoint reports about the privileged helper. */
export type HelperHealth =
  | { reachable: true; version: string; uptimeSeconds: number }
  | { reachable: false; error: string };

/** Health of the panel: the API itself and its link to panel-helper. */
export interface PanelHealth {
  status: 'ok' | 'degraded';
  version: string;
  helper: HelperHealth;
}

/** Health checks for the API process and the helper behind it. */
@Injectable()
export class AppService {
  constructor(@Inject(HELPER_RPC) private readonly helper: HelperRpc) {}

  /** "degraded" means the API is up but cannot reach the helper. */
  async getHealth(): Promise<PanelHealth> {
    const helper = await this.checkHelper();
    return {
      status: helper.reachable ? 'ok' : 'degraded',
      version: APP_VERSION,
      helper,
    };
  }

  private async checkHelper(): Promise<HelperHealth> {
    try {
      const pong = await this.helper.call('system.ping', {});
      return {
        reachable: true,
        version: pong.version,
        uptimeSeconds: pong.uptimeSeconds,
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      return { reachable: false, error: message };
    }
  }
}
