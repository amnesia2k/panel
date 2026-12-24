import { Inject, Injectable } from '@nestjs/common';
import type {
  ServicesControlResult,
  ServicesGetResult,
  ServicesListResult,
} from '@panel/protocol';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';
import type { ServiceAction } from '../dtos/services.dto';

/**
 * systemd services through the helper. The helper applies the guards: the
 * panel's own units are refused, and SSH, D-Bus and systemd's own need the
 * password again (1006) and the name typed before they can be stopped.
 */
@Injectable()
export class ServicesService {
  constructor(@Inject(HELPER_RPC) private readonly helper: HelperRpc) {}

  list(ticket: string): Promise<ServicesListResult> {
    return this.call(() => this.helper.call('services.list', {}, ticket));
  }

  get(ticket: string, name: string, lines?: number): Promise<ServicesGetResult> {
    return this.call(() =>
      this.helper.call(
        'services.get',
        lines === undefined ? { name } : { name, lines },
        ticket,
      ),
    );
  }

  control(
    ticket: string,
    name: string,
    action: ServiceAction,
    confirm?: string,
  ): Promise<ServicesControlResult> {
    return this.call(() =>
      this.helper.call(
        'services.control',
        confirm === undefined ? { name, action } : { name, action, confirm },
        ticket,
      ),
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
