import { Inject, Injectable, Logger } from '@nestjs/common';
import { arch, cpus, hostname, release } from 'node:os';
import type { SystemInfoResult, SystemRebootResult } from '@panel/protocol';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';
import { serverAddresses, type ServerAddress } from '../domain/addresses';
import { parseOsRelease } from '../domain/os-release';
import { SYSTEM_INFO_CACHE_MS } from '../monitoring.constants';
import {
  SYSTEM_SOURCE,
  type SystemSource,
} from '../providers/system-source.interface';
import { ProcReaderService } from './proc-reader.service';

/** GET /system/info */
export interface SystemInfo {
  hostname: string;
  /** e.g. "Ubuntu 24.04.1 LTS" */
  os: string;
  kernel: string;
  /** amd64 or arm64, the names release tarballs use. */
  arch: string;
  /** systemd-detect-virt output ("kvm", "none"), or "unknown" without the helper. */
  virtualization: string;
  /** An upgrade needs a restart (false without the helper). */
  rebootRequired: boolean;
  /** The packages that asked for it. */
  rebootPackages: string[];
  cpuModel: string;
  cpuCount: number;
  memoryTotalBytes: number;
  /** When the server booted (ISO 8601). */
  bootedAt: string;
  addresses: ServerAddress[];
}

/** Node's names for the architectures the panel ships for. */
const ARCH_NAMES: Readonly<Record<string, string>> = {
  x64: 'amd64',
  arm64: 'arm64',
};

/**
 * Facts about the server for the dashboard header. The helper answers the
 * static part (it runs systemd-detect-virt, which the API may not run
 * itself); if it is down, the API fills in what it can read on its own so
 * the dashboard still shows which server this is.
 */
@Injectable()
export class SystemInfoService {
  private readonly logger = new Logger(SystemInfoService.name);
  private cached?: { at: number; value: SystemInfoResult };

  constructor(
    @Inject(HELPER_RPC) private readonly helper: HelperRpc,
    @Inject(SYSTEM_SOURCE) private readonly source: SystemSource,
    private readonly reader: ProcReaderService,
  ) {}

  /** `ticket` is the caller's helper ticket (system.info needs a viewer). */
  async info(ticket: string): Promise<SystemInfo> {
    const base = await this.staticInfo(ticket);
    const memory = this.reader.readMemory();
    const uptime = this.reader.readUptimeSeconds();
    const cpuList = cpus();
    return {
      ...base,
      cpuModel: cpuList[0]?.model.trim() || 'unknown',
      cpuCount: cpuList.length,
      memoryTotalBytes: memory?.totalBytes ?? 0,
      bootedAt: new Date(
        this.reader.now() - (uptime ?? 0) * 1000,
      ).toISOString(),
      addresses: serverAddresses(
        this.source.networkInterfaces(),
        this.reader.virtualInterfaces(),
      ),
    };
  }

  /**
   * Restarts the server a few seconds from now. Admin only, and the helper
   * wants a fresh password (it answers 1006). Forgets the cached facts so
   * the reboot notice goes once the server is back.
   */
  async reboot(ticket: string): Promise<SystemRebootResult> {
    try {
      const result = await this.helper.call('system.reboot', {}, ticket);
      this.cached = undefined;
      return result;
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }

  private async staticInfo(ticket: string): Promise<SystemInfoResult> {
    const now = this.reader.now();
    if (this.cached && now - this.cached.at < SYSTEM_INFO_CACHE_MS)
      return this.cached.value;
    try {
      const value = await this.helper.call('system.info', {}, ticket);
      this.cached = { at: now, value };
      return value;
    } catch (error: unknown) {
      // Not cached: the helper's answer replaces this as soon as it is back.
      this.logger.warn(
        `system.info from the helper failed, using local facts: ${error instanceof Error ? error.name : 'unknown'}`,
      );
      return this.localInfo();
    }
  }

  private localInfo(): SystemInfoResult {
    const osRelease = parseOsRelease(
      this.source.readText('/etc/os-release') ?? '',
    );
    return {
      hostname: hostname(),
      os: osRelease.get('PRETTY_NAME') ?? 'unknown',
      kernel: release(),
      arch: ARCH_NAMES[arch()] ?? arch(),
      virtualization: 'unknown',
      rebootRequired: false,
      rebootPackages: [],
    };
  }
}
