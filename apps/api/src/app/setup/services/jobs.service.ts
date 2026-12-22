import { Inject, Injectable } from '@nestjs/common';
import type { Job, JobGetResult } from '@panel/protocol';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';

/** Jobs started from recipes, read from the helper's change journal. */
@Injectable()
export class JobsService {
  constructor(@Inject(HELPER_RPC) private readonly helper: HelperRpc) {}

  async list(ticket: string): Promise<Job[]> {
    try {
      const result = await this.helper.call('job.list', {}, ticket);
      return result.jobs;
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }

  /**
   * The job plus output lines after `after`. The page polls with the
   * returned `next` while the job runs, so each poll only carries new lines.
   */
  async get(ticket: string, id: string, after: number): Promise<JobGetResult> {
    try {
      return await this.helper.call('job.get', { id, after }, ticket);
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }

  /**
   * Starts a job that reverses a finished one. The helper refuses (409)
   * when it isn't the newest job for its recipe, or the server changed since.
   */
  async undo(ticket: string, id: string): Promise<Job> {
    try {
      const result = await this.helper.call('job.undo', { id }, ticket);
      return result.job;
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }
}
