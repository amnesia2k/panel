import { Inject, Injectable } from '@nestjs/common';
import type {
  DockerLogsResult,
  DockerOverviewResult,
  DockerStatsResult,
} from '@panel/protocol';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';
import type { ContainerAction } from '../dtos/docker.dto';

/**
 * Docker through the helper, which only knows reads and container start,
 * stop, restart and remove, plus image remove. Removing anything needs the
 * password within 5 minutes (1006).
 */
@Injectable()
export class DockerService {
  constructor(@Inject(HELPER_RPC) private readonly helper: HelperRpc) {}

  overview(ticket: string): Promise<DockerOverviewResult> {
    return this.call(() => this.helper.call('docker.overview', {}, ticket));
  }

  stats(ticket: string): Promise<DockerStatsResult> {
    return this.call(() => this.helper.call('docker.stats', {}, ticket));
  }

  logs(ticket: string, id: string, lines: number): Promise<DockerLogsResult> {
    return this.call(() =>
      this.helper.call('docker.logs', { id, lines }, ticket),
    );
  }

  async control(
    ticket: string,
    id: string,
    action: ContainerAction,
  ): Promise<null> {
    await this.call(() =>
      this.helper.call('docker.control', { id, action }, ticket),
    );
    return null;
  }

  async removeImage(ticket: string, id: string): Promise<null> {
    await this.call(() =>
      this.helper.call('docker.imageRemove', { id }, ticket),
    );
    return null;
  }

  private async call<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }
}
