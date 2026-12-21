/** Cumulative CPU time from one /proc/stat line, in clock ticks. */
export interface CpuTimes {
  /** Everything except idle and iowait. */
  busy: number;
  idle: number;
  /** Idle while waiting on disk: high values mean the disks are the bottleneck. */
  iowait: number;
  /** Time the hypervisor gave to other guests: high on oversold VPSs. */
  steal: number;
  total: number;
}

/** The whole machine and each core, as read from /proc/stat. */
export interface CpuCounters {
  total: CpuTimes;
  cores: CpuTimes[];
}

/** CPU use between two readings, in percent of the time that passed. */
export interface CpuUsage {
  percent: number;
  iowaitPercent: number;
  stealPercent: number;
}

/** Fields before guest time: user nice system idle iowait irq softirq steal. */
const COUNTED_FIELDS = 8;
const IDLE_FIELD = 3;
const IOWAIT_FIELD = 4;
const STEAL_FIELD = 7;
/** user nice system idle: every kernel since 2.6 has at least these. */
const MIN_FIELDS = 4;

/**
 * Guest time is left out on purpose: the kernel already counts it inside
 * user and nice, so adding it would count it twice.
 */
function toCpuTimes(fields: number[]): CpuTimes | undefined {
  if (fields.length < MIN_FIELDS || fields.some((n) => !Number.isFinite(n)))
    return undefined;
  const counted = fields.slice(0, COUNTED_FIELDS);
  const total = counted.reduce((sum, n) => sum + n, 0);
  const idle = counted[IDLE_FIELD] ?? 0;
  const iowait = counted[IOWAIT_FIELD] ?? 0;
  return {
    busy: total - idle - iowait,
    idle,
    iowait,
    steal: counted[STEAL_FIELD] ?? 0,
    total,
  };
}

/** Parses the cpu lines of /proc/stat. Undefined if the total line is missing. */
export function parseProcStat(text: string): CpuCounters | undefined {
  let total: CpuTimes | undefined;
  const cores: CpuTimes[] = [];
  for (const line of text.split('\n')) {
    if (!line.startsWith('cpu')) continue;
    const [label, ...fields] = line.trim().split(/\s+/);
    const times = toCpuTimes(fields.map(Number));
    if (!times) continue;
    if (label === 'cpu') total = times;
    else cores.push(times);
  }
  return total ? { total, cores } : undefined;
}

function percentOf(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.min(100, Math.max(0, (part / whole) * 100));
}

/** How busy the CPU was between two readings of the same counters. */
export function cpuUsage(previous: CpuTimes, current: CpuTimes): CpuUsage {
  const elapsed = current.total - previous.total;
  return {
    percent: percentOf(current.busy - previous.busy, elapsed),
    iowaitPercent: percentOf(current.iowait - previous.iowait, elapsed),
    stealPercent: percentOf(current.steal - previous.steal, elapsed),
  };
}

/**
 * Busy percent per core. Cores are matched by position; if a core went
 * offline between readings, only the cores present in both are reported.
 */
export function coreUsage(
  previous: readonly CpuTimes[],
  current: readonly CpuTimes[],
): number[] {
  const count = Math.min(previous.length, current.length);
  const usage: number[] = [];
  for (let i = 0; i < count; i++) {
    usage.push(cpuUsage(previous[i]!, current[i]!).percent);
  }
  return usage;
}
