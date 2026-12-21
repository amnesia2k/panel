import { Injectable } from '@nestjs/common';
import { readdirSync, readFileSync, statfsSync } from 'node:fs';
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';
import type { FsStats } from '../domain/filesystems';
import type { SystemSource } from './system-source.interface';

/**
 * Reads the real machine. Synchronous on purpose: /proc and /sys files are
 * generated in memory by the kernel and return in microseconds, and statfs is
 * only called on local disk filesystems (see selectFilesystems).
 */
@Injectable()
export class LinuxSystemSource implements SystemSource {
  readText(path: string): string | undefined {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return undefined;
    }
  }

  listDir(path: string): string[] {
    try {
      return readdirSync(path);
    } catch {
      return [];
    }
  }

  statfs(path: string): FsStats | undefined {
    try {
      const stats = statfsSync(path);
      return {
        type: stats.type,
        blockSize: stats.bsize,
        blocks: stats.blocks,
        blocksFree: stats.bfree,
        blocksAvailable: stats.bavail,
      };
    } catch {
      return undefined;
    }
  }

  networkInterfaces(): Record<string, NetworkInterfaceInfo[] | undefined> {
    try {
      return networkInterfaces();
    } catch {
      // Fails with EAFNOSUPPORT if the sandbox ever drops AF_NETLINK.
      return {};
    }
  }
}
