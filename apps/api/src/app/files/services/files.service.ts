import { Inject, Injectable } from '@nestjs/common';
import type { FilesListResult, FilesReadResult } from '@panel/protocol';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';

/**
 * Browsing an app's folder, read-only. The helper decides which folders
 * may be opened, keeps every read inside them, and asks for the password
 * again (1006) before showing a file that likely holds secrets.
 */
@Injectable()
export class FilesService {
  constructor(@Inject(HELPER_RPC) private readonly helper: HelperRpc) {}

  list(ticket: string, dir: string, path: string): Promise<FilesListResult> {
    return this.call(() =>
      this.helper.call('files.list', { dir, path }, ticket),
    );
  }

  read(ticket: string, dir: string, path: string): Promise<FilesReadResult> {
    return this.call(() =>
      this.helper.call('files.read', { dir, path }, ticket),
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
