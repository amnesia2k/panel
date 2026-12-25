import { Inject, Injectable } from '@nestjs/common';
import type {
  FilesCreateResult,
  FilesDeleteResult,
  FilesGitHeadResult,
  FilesGitResult,
  FilesListResult,
  FilesReadResult,
  FilesRenameResult,
  FilesWriteResult,
} from '@panel/protocol';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';

/**
 * Browsing and editing an app's folder. The helper decides which folders
 * may be opened, keeps every path inside them, makes changes as the
 * folder's owner (never root), refuses a save over a file that changed
 * since it was opened (409), and asks for the password again (1006) before
 * showing or changing a file that likely holds secrets.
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

  write(
    ticket: string,
    file: { dir: string; path: string; content: string; baseSha256: string },
  ): Promise<FilesWriteResult> {
    return this.call(() => this.helper.call('files.write', file, ticket));
  }

  create(
    ticket: string,
    dir: string,
    path: string,
    kind: 'file' | 'dir',
  ): Promise<FilesCreateResult> {
    return this.call(() =>
      this.helper.call('files.create', { dir, path, kind }, ticket),
    );
  }

  rename(
    ticket: string,
    dir: string,
    from: string,
    to: string,
  ): Promise<FilesRenameResult> {
    return this.call(() =>
      this.helper.call('files.rename', { dir, from, to }, ticket),
    );
  }

  delete(ticket: string, dir: string, path: string): Promise<FilesDeleteResult> {
    return this.call(() =>
      this.helper.call('files.delete', { dir, path }, ticket),
    );
  }

  git(ticket: string, dir: string): Promise<FilesGitResult> {
    return this.call(() => this.helper.call('files.git', { dir }, ticket));
  }

  gitHead(
    ticket: string,
    dir: string,
    path: string,
  ): Promise<FilesGitHeadResult> {
    return this.call(() =>
      this.helper.call('files.gitHead', { dir, path }, ticket),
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
