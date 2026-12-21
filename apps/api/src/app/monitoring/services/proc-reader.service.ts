import { Inject, Injectable } from '@nestjs/common';
import { parseProcStat, type CpuCounters } from '../domain/cpu';
import { countedDisks, parseDiskstats } from '../domain/disk-io';
import {
  parseMounts,
  selectFilesystems,
  toFilesystemUsage,
  type FilesystemUsage,
} from '../domain/filesystems';
import { parseLoadavg, parseUptime } from '../domain/load';
import { parseMeminfo, type MemoryUsage } from '../domain/memory';
import type { RawSample } from '../domain/metric-snapshot';
import { countedInterfaces, parseNetDev } from '../domain/network';
import {
  SYSTEM_SOURCE,
  type SystemSource,
} from '../providers/system-source.interface';

/** Where Linux lists virtual network devices (bridges, veth, tunnels). */
export const VIRTUAL_NET_DIR = '/sys/devices/virtual/net';

/** Reads one raw sample of the machine from /proc and /sys. */
@Injectable()
export class ProcReaderService {
  /** The clock, swappable in tests. */
  now: () => number = () => Date.now();

  constructor(@Inject(SYSTEM_SOURCE) private readonly source: SystemSource) {}

  /**
   * A full sample, or undefined when /proc can't be read (not Linux, or a
   * sandbox hiding it). CPU and memory are required; the rest degrade to
   * empty so one odd file never blanks the whole dashboard.
   */
  read(): RawSample | undefined {
    const at = this.now();
    const cpu = this.readCpu();
    const memory = this.readMemory();
    if (!cpu || !memory) return undefined;
    return {
      at,
      cpu,
      memory,
      load: this.parse('/proc/loadavg', parseLoadavg) ?? {
        one: 0,
        five: 0,
        fifteen: 0,
      },
      uptimeSeconds: this.readUptimeSeconds() ?? 0,
      interfaces: countedInterfaces(
        this.parse('/proc/net/dev', parseNetDev) ?? [],
        this.virtualInterfaces(),
      ),
      disks: countedDisks(
        this.parse('/proc/diskstats', parseDiskstats) ?? [],
        new Set(this.source.listDir('/sys/block')),
      ),
      filesystems: this.readFilesystems(),
    };
  }

  /** Total CPU counters only, for the process list's time window. */
  readCpu(): CpuCounters | undefined {
    return this.parse('/proc/stat', parseProcStat);
  }

  readMemory(): MemoryUsage | undefined {
    return this.parse('/proc/meminfo', parseMeminfo);
  }

  readUptimeSeconds(): number | undefined {
    return this.parse('/proc/uptime', parseUptime);
  }

  /** Names of virtual network devices, to leave out of traffic and addresses. */
  virtualInterfaces(): Set<string> {
    return new Set(this.source.listDir(VIRTUAL_NET_DIR));
  }

  private readFilesystems(): FilesystemUsage[] {
    const mounts = selectFilesystems(
      this.parse('/proc/self/mounts', parseMounts) ?? [],
    );
    const usage: FilesystemUsage[] = [];
    for (const entry of mounts) {
      const stats = this.source.statfs(entry.mount);
      const fs = stats ? toFilesystemUsage(entry, stats) : undefined;
      if (fs) usage.push(fs);
    }
    return usage;
  }

  private parse<T>(path: string, parser: (text: string) => T): T | undefined {
    const text = this.source.readText(path);
    return text === undefined ? undefined : parser(text);
  }
}
