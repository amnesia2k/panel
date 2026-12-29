import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import {
  FILE_PINS_REPOSITORY,
  type FilePin,
  type FilePinsRepository,
} from '../repositories/file-pins.repository';

/** A side list longer than this stops being quicker than typing the path. */
export const MAX_PINS_PER_ACCOUNT = 50;

/**
 * Pinned folders in the file explorer's side list, per account. Only the
 * path is kept: the explorer still checks access each time one is opened.
 */
@Injectable()
export class FilePinsService {
  constructor(
    @Inject(FILE_PINS_REPOSITORY) private readonly pins: FilePinsRepository,
  ) {}

  list(account: string): FilePin[] {
    return this.pins.list(account);
  }

  add(account: string, path: string): FilePin[] {
    const clean = normalizePinPath(path);
    const already = this.pins.list(account).some((p) => p.path === clean);
    if (!already && this.pins.count(account) >= MAX_PINS_PER_ACCOUNT) {
      throw new BadRequestException(
        `You can pin up to ${MAX_PINS_PER_ACCOUNT} folders. Unpin one first.`,
      );
    }
    this.pins.add(account, clean, Date.now());
    return this.pins.list(account);
  }

  remove(account: string, path: string): FilePin[] {
    this.pins.remove(account, normalizePinPath(path));
    return this.pins.list(account);
  }
}

/** One spelling per folder: no trailing slash, no doubled ones. */
export function normalizePinPath(path: string): string {
  // Split and join rather than a regex: /\/+$/ backtracks polynomially on
  // a long run of slashes, and the path comes from the request.
  const parts = path.split('/').filter((part) => part !== '');
  const clean = (path.startsWith('/') ? '/' : '') + parts.join('/');
  return clean === '' ? '/' : clean;
}
