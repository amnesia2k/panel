import type { NetworkInterfaceInfo } from 'node:os';
import type { FsStats } from '../domain/filesystems';

/** DI token for SystemSource. */
export const SYSTEM_SOURCE = Symbol('SYSTEM_SOURCE');

/**
 * How monitoring reads the machine. Everything it needs is world-readable
 * (/proc, /sys, /etc/passwd), so the API reads it itself instead of asking
 * the root helper. Tests pass a fake with fixture text.
 *
 * Every method returns undefined or [] instead of throwing: a process can
 * exit between listing /proc and reading its files, and on a developer's
 * Windows or macOS machine none of these paths exist.
 */
export interface SystemSource {
  readText(path: string): string | undefined;
  listDir(path: string): string[];
  statfs(path: string): FsStats | undefined;
  networkInterfaces(): Record<string, NetworkInterfaceInfo[] | undefined>;
}
