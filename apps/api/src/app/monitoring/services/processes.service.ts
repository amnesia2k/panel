import { Inject, Injectable } from '@nestjs/common';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  formatCommand,
  isProcRestricted,
  memoryPercent,
  parsePasswd,
  parseProcessStat,
  parseProcessStatus,
  processCpuPercent,
  sortProcesses,
  type ProcessInfo,
  type ProcessReading,
} from '../domain/processes';
import {
  PROCESS_BASELINE_GAP_MS,
  PROCESS_BASELINE_MAX_AGE_MS,
  PROCESS_COMMAND_MAX_LENGTH,
  USER_NAMES_CACHE_MS,
  type ProcessSort,
} from '../monitoring.constants';
import {
  SYSTEM_SOURCE,
  type SystemSource,
} from '../providers/system-source.interface';
import { ProcReaderService } from './proc-reader.service';

/** GET /processes */
export interface ProcessList {
  processes: ProcessInfo[];
  /** How many processes the panel could see. */
  total: number;
  /**
   * /proc is mounted with hidepid, so other users' processes are hidden
   * from the panel and the list is partial.
   */
  restricted: boolean;
}

/** Every visible process at one moment, plus the machine's CPU clock. */
interface ProcessSnapshot {
  at: number;
  totalTicks: number;
  cpuCount: number;
  readings: Map<number, ProcessReading>;
}

/** The top processes by CPU or memory, like the first screen of top. */
@Injectable()
export class ProcessesService {
  private previous?: ProcessSnapshot;
  private inFlight: Promise<ProcessList> | null = null;
  private userNames = new Map<number, string>();
  private userNamesReadAt = -Infinity;
  /** Waits between baseline readings; swappable in tests. */
  wait: (ms: number) => Promise<unknown> = (ms) => sleep(ms);

  constructor(
    @Inject(SYSTEM_SOURCE) private readonly source: SystemSource,
    private readonly reader: ProcReaderService,
  ) {}

  /**
   * Concurrent callers (two open tabs) share one reading: walking /proc
   * twice at the same moment would only double the work.
   */
  list(sort: ProcessSort, limit: number): Promise<ProcessList> {
    this.inFlight ??= this.read().finally(() => {
      this.inFlight = null;
    });
    // Command lines are read only for the rows shown, not every process.
    return this.inFlight.then((all) => ({
      ...all,
      processes: sortProcesses(all.processes, sort)
        .slice(0, limit)
        .map((p) => ({ ...p, command: this.command(p) })),
    }));
  }

  private async read(): Promise<ProcessList> {
    const baseline = await this.baseline();
    const current = this.snapshot();
    if (!current) return { processes: [], total: 0, restricted: false };
    this.previous = current;

    const memoryTotal = this.reader.readMemory()?.totalBytes ?? 0;
    const window = {
      totalTicks: baseline ? current.totalTicks - baseline.totalTicks : 0,
      cpuCount: current.cpuCount,
    };
    const names = this.users(current.at);
    const processes = [...current.readings.values()].map((p): ProcessInfo => ({
      pid: p.pid,
      name: p.name,
      user: names.get(p.uid) ?? String(p.uid),
      state: p.state,
      cpuPercent: processCpuPercent(
        baseline?.readings.get(p.pid)?.cpuTicks,
        p.cpuTicks,
        window,
      ),
      memoryBytes: p.rssBytes,
      memoryPercent: memoryPercent(p.rssBytes, memoryTotal),
      command: '',
    }));
    return {
      processes,
      total: processes.length,
      restricted: isProcRestricted(this.source.readText('/proc/mounts') ?? ''),
    };
  }

  /**
   * The earlier reading to measure CPU against. Reuses the last one while it
   * is fresh (a dashboard refreshing every few seconds); otherwise takes one
   * now and waits a moment, so the first request still gets real numbers.
   */
  private async baseline(): Promise<ProcessSnapshot | undefined> {
    const previous = this.previous;
    if (
      previous &&
      this.reader.now() - previous.at < PROCESS_BASELINE_MAX_AGE_MS
    )
      return previous;
    const fresh = this.snapshot();
    await this.wait(PROCESS_BASELINE_GAP_MS);
    return fresh;
  }

  private snapshot(): ProcessSnapshot | undefined {
    const cpu = this.reader.readCpu();
    if (!cpu) return undefined;
    const readings = new Map<number, ProcessReading>();
    for (const entry of this.source.listDir('/proc')) {
      if (!/^\d+$/.test(entry)) continue;
      const reading = this.readProcess(entry);
      if (reading) readings.set(reading.pid, reading);
    }
    return {
      at: this.reader.now(),
      totalTicks: cpu.total.total,
      cpuCount: Math.max(1, cpu.cores.length),
      readings,
    };
  }

  /**
   * Undefined when the process exited mid-read or is hidden from the panel
   * (hidepid): both are normal, not errors.
   */
  private readProcess(pid: string): ProcessReading | undefined {
    const statText = this.source.readText(`/proc/${pid}/stat`);
    const statusText = this.source.readText(`/proc/${pid}/status`);
    if (!statText || !statusText) return undefined;
    const stat = parseProcessStat(statText);
    const status = parseProcessStatus(statusText);
    return stat && status ? { ...stat, ...status } : undefined;
  }

  /**
   * Full command lines can hold arguments people consider private, but any
   * account on the server can already read them with `ps` (unless hidepid is
   * on, in which case the panel can't either), and only logged-in server
   * accounts see this list.
   */
  private command(p: ProcessInfo): string {
    return formatCommand(
      this.source.readText(`/proc/${p.pid}/cmdline`),
      p.name,
      PROCESS_COMMAND_MAX_LENGTH,
    );
  }

  private users(now: number): Map<number, string> {
    if (now - this.userNamesReadAt < USER_NAMES_CACHE_MS) return this.userNames;
    this.userNames = parsePasswd(this.source.readText('/etc/passwd') ?? '');
    this.userNamesReadAt = now;
    return this.userNames;
  }
}
