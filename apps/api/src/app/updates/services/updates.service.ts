import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type {
  PanelUpdateResult,
  PanelUpdateStatusResult,
} from '@panel/protocol';
import { ErrorCodes } from '../../../common/exceptions/error-codes.enum';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';
import { UpdateCheckService } from './update-check.service';

/**
 * Starting an update and following it. The helper runs the release's own
 * installer (signature check, database backup, health check, rollback) in
 * its own systemd unit, and wants the password from the last 5 minutes.
 */
@Injectable()
export class UpdatesService {
  constructor(
    @Inject(HELPER_RPC) private readonly helper: HelperRpc,
    private readonly checks: UpdateCheckService,
  ) {}

  /** Only the release the last check found: never a version typed by hand. */
  async apply(ticket: string, version: string): Promise<PanelUpdateResult> {
    const { latest, available } = this.checks.overview();
    if (!available || latest?.version !== version) {
      throw new HttpException(
        {
          message: `Check for updates first: ${version} isn't the newest release found.`,
          code: ErrorCodes.RESOURCE_CONFLICT,
        },
        HttpStatus.CONFLICT,
      );
    }
    return this.call(() =>
      this.helper.call('panel.update', { version }, ticket),
    );
  }

  status(ticket: string): Promise<PanelUpdateStatusResult> {
    return this.call(() => this.helper.call('panel.updateStatus', {}, ticket));
  }

  private async call<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }
}
