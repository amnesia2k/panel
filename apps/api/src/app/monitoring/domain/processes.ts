import type { ProcessSort } from '../monitoring.constants';

/** The parts of /proc/<pid>/stat the process list uses. */
export interface ProcessStat {
  pid: number;
  /** Executable name, at most 15 characters (the kernel truncates it). */
  name: string;
  /** R running, S sleeping, D disk wait, Z zombie, T stopped, I idle. */
  state: string;
  /** user + system CPU time, in clock ticks. */
  cpuTicks: number;
}

/** The parts of /proc/<pid>/status the process list uses. */
export interface ProcessStatus {
  uid: number;
  /** Resident memory. Kernel threads have none. */
  rssBytes: number;
}

/** One process, read once. */
export interface ProcessReading extends ProcessStat, ProcessStatus {}

/** One row of the process list. */
export interface ProcessInfo {
  pid: number;
  name: string;
  user: string;
  state: string;
  /** Like top: 100 means one full core, so it can exceed 100 on multi-core. */
  cpuPercent: number;
  memoryBytes: number;
  memoryPercent: number;
  command: string;
}

/** Fields counted from the state field, which follows the ")" after the name. */
const STATE_FIELD = 0;
const UTIME_FIELD = 11;
const STIME_FIELD = 12;
const KIB = 1024;

/**
 * Parses /proc/<pid>/stat. The name sits in parentheses and may itself
 * contain spaces or ")", so the fields are split after the last ")".
 */
export function parseProcessStat(text: string): ProcessStat | undefined {
  const open = text.indexOf('(');
  const close = text.lastIndexOf(')');
  if (open < 0 || close < open) return undefined;
  const pid = Number(text.slice(0, open).trim());
  const fields = text
    .slice(close + 1)
    .trim()
    .split(/\s+/);
  const utime = Number(fields[UTIME_FIELD]);
  const stime = Number(fields[STIME_FIELD]);
  const state = fields[STATE_FIELD];
  if (!Number.isInteger(pid) || !state) return undefined;
  if (!Number.isFinite(utime) || !Number.isFinite(stime)) return undefined;
  return {
    pid,
    name: text.slice(open + 1, close),
    state,
    cpuTicks: utime + stime,
  };
}

/** Parses the Uid and VmRSS lines of /proc/<pid>/status. */
export function parseProcessStatus(text: string): ProcessStatus | undefined {
  const uid = /^Uid:\s+(\d+)/m.exec(text);
  if (!uid) return undefined;
  const rss = /^VmRSS:\s+(\d+)\s+kB/m.exec(text);
  return {
    uid: Number(uid[1]),
    rssBytes: rss ? Number(rss[1]) * KIB : 0,
  };
}

/** uid → user name, from /etc/passwd. */
export function parsePasswd(text: string): Map<number, string> {
  const names = new Map<number, string>();
  for (const line of text.split('\n')) {
    const [name, , uid] = line.split(':');
    if (!name || uid === undefined || !/^\d+$/.test(uid)) continue;
    if (!names.has(Number(uid))) names.set(Number(uid), name);
  }
  return names;
}

/**
 * /proc/<pid>/cmdline separates arguments with NUL. Kernel threads have an
 * empty one, so they show as "[name]" like ps does.
 */
export function formatCommand(
  cmdline: string | undefined,
  name: string,
  maxLength: number,
): string {
  const command = (cmdline ?? '').split('\0').join(' ').trim();
  if (!command) return `[${name}]`;
  return command.length > maxLength
    ? `${command.slice(0, maxLength - 1)}…`
    : command;
}

/**
 * Whether /proc is mounted with hidepid: other users' processes are then
 * hidden from the panel (it runs as its own user), so the list is partial.
 */
export function isProcRestricted(mountsText: string): boolean {
  for (const line of mountsText.split('\n')) {
    const [, mount, type, options] = line.split(' ');
    if (mount !== '/proc' || type !== 'proc' || !options) continue;
    const hidepid = /(?:^|,)hidepid=([^,]+)/.exec(options)?.[1];
    if (hidepid && hidepid !== '0' && hidepid !== 'off') return true;
  }
  return false;
}

/** Inputs to turn two readings into CPU percentages. */
export interface CpuWindow {
  /** Ticks the whole machine counted between the readings, all cores. */
  totalTicks: number;
  cpuCount: number;
}

const TENTHS = 10;
const roundToTenth = (n: number) => Math.round(n * TENTHS) / TENTHS;

/**
 * CPU percent of one process. The machine's total ticks divided by the core
 * count is the time that passed, in the same unit as process ticks, so the
 * kernel's tick rate never has to be known.
 */
export function processCpuPercent(
  previousTicks: number | undefined,
  currentTicks: number,
  window: CpuWindow,
): number {
  const elapsed = window.totalTicks / Math.max(1, window.cpuCount);
  // A new process (no earlier reading) counts from zero: it started inside the window.
  const used = currentTicks - (previousTicks ?? 0);
  if (elapsed <= 0 || used <= 0) return 0;
  return roundToTenth((used / elapsed) * 100);
}

/** Sorts rows for the chosen column, biggest first, ties by pid. */
export function sortProcesses(
  rows: readonly ProcessInfo[],
  sort: ProcessSort,
): ProcessInfo[] {
  const key = sort === 'cpu' ? 'cpuPercent' : 'memoryBytes';
  return [...rows].sort((a, b) => b[key] - a[key] || a.pid - b.pid);
}

/** Memory of a process as a percent of the machine's RAM. */
export function memoryPercent(rssBytes: number, totalBytes: number): number {
  if (totalBytes <= 0) return 0;
  return roundToTenth((rssBytes / totalBytes) * 100);
}
