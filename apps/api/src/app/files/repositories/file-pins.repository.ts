/** DI token for FilePinsRepository. */
export const FILE_PINS_REPOSITORY = Symbol('FILE_PINS_REPOSITORY');

/** A folder an account pinned in the file explorer's side list. */
export interface FilePin {
  path: string;
  createdAt: number;
}

/** Each account's pinned folders, oldest first. */
export interface FilePinsRepository {
  list(account: string): FilePin[];
  /** Adds the pin; pinning a folder twice keeps one. */
  add(account: string, path: string, createdAt: number): void;
  remove(account: string, path: string): boolean;
  count(account: string): number;
}
