import { Inject, Injectable } from '@nestjs/common';
import type {
  LogsFileResult,
  LogsFilesResult,
  LogsJournalParams,
  LogsJournalResult,
  SystemSchedulesResult,
} from '@panel/protocol';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';
import type { JournalQueryDto } from '../dtos/logs.dto';

/**
 * Logs through the helper. It only opens files beneath /var/log and PM2's
 * log folders, so a link can't lead anywhere else.
 */
@Injectable()
export class LogsService {
  constructor(@Inject(HELPER_RPC) private readonly helper: HelperRpc) {}

  journal(ticket: string, query: JournalQueryDto): Promise<LogsJournalResult> {
    const params: LogsJournalParams = { lines: query.lines };
    if (query.unit) params.unit = query.unit;
    if (query.priority !== undefined) params.priority = query.priority;
    if (query.since) params.since = query.since;
    if (query.after) params.after = query.after;
    return this.call(() => this.helper.call('logs.journal', params, ticket));
  }

  files(ticket: string): Promise<LogsFilesResult> {
    return this.call(() => this.helper.call('logs.files', {}, ticket));
  }

  file(ticket: string, path: string, lines: number): Promise<LogsFileResult> {
    return this.call(() =>
      this.helper.call('logs.file', { path, lines }, ticket),
    );
  }

  schedules(ticket: string): Promise<SystemSchedulesResult> {
    return this.call(() => this.helper.call('system.schedules', {}, ticket));
  }

  private async call<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }
}
