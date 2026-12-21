import type { HistoryMetric } from '../monitoring.constants';
import { coreUsage, cpuUsage, type CpuCounters } from './cpu';
import type { DiskCounters } from './disk-io';
import type { FilesystemUsage } from './filesystems';
import type { LoadAverage } from './load';
import type { MemoryUsage } from './memory';
import type { InterfaceCounters } from './network';

/** Everything read from /proc in one pass. Counters are cumulative. */
export interface RawSample {
  /** When it was read (ms since epoch). */
  at: number;
  cpu: CpuCounters;
  memory: MemoryUsage;
  load: LoadAverage;
  uptimeSeconds: number;
  /** Only the interfaces that count (see countedInterfaces). */
  interfaces: InterfaceCounters[];
  /** Only the disks that count (see countedDisks). */
  disks: DiskCounters[];
  filesystems: FilesystemUsage[];
}

/** Traffic of one interface, per second. */
export interface InterfaceRate {
  name: string;
  rxBytesPerSecond: number;
  txBytesPerSecond: number;
}

/** What the dashboard shows: rates between two samples plus current gauges. */
export interface MetricSnapshot {
  /** When the later sample was read (ms since epoch). */
  at: number;
  /** Seconds the rates were averaged over. */
  intervalSeconds: number;
  cpu: {
    percent: number;
    iowaitPercent: number;
    stealPercent: number;
    cores: number[];
  };
  memory: MemoryUsage;
  load: LoadAverage;
  uptimeSeconds: number;
  network: {
    rxBytesPerSecond: number;
    txBytesPerSecond: number;
    interfaces: InterfaceRate[];
  };
  diskIo: {
    readBytesPerSecond: number;
    writeBytesPerSecond: number;
  };
  filesystems: FilesystemUsage[];
}

const TENTHS = 10;

/** One decimal place: finer than anyone reads a gauge. */
function roundToTenth(value: number): number {
  return Math.round(value * TENTHS) / TENTHS;
}

/**
 * Per-second change of a counter. A counter that went down was reset
 * (interface re-created, disk re-attached), so that interval reads as zero
 * instead of a huge negative spike.
 */
export function ratePerSecond(
  previous: number,
  current: number,
  seconds: number,
): number {
  if (seconds <= 0 || current < previous) return 0;
  return Math.round((current - previous) / seconds);
}

function interfaceRates(
  previous: readonly InterfaceCounters[],
  current: readonly InterfaceCounters[],
  seconds: number,
): InterfaceRate[] {
  const before = new Map(previous.map((iface) => [iface.name, iface]));
  const rates: InterfaceRate[] = [];
  for (const iface of current) {
    const old = before.get(iface.name);
    // An interface that just appeared has no previous reading to compare.
    if (!old) continue;
    rates.push({
      name: iface.name,
      rxBytesPerSecond: ratePerSecond(old.rxBytes, iface.rxBytes, seconds),
      txBytesPerSecond: ratePerSecond(old.txBytes, iface.txBytes, seconds),
    });
  }
  return rates;
}

function diskRates(
  previous: readonly DiskCounters[],
  current: readonly DiskCounters[],
  seconds: number,
): MetricSnapshot['diskIo'] {
  const before = new Map(previous.map((disk) => [disk.name, disk]));
  let readBytesPerSecond = 0;
  let writeBytesPerSecond = 0;
  for (const disk of current) {
    const old = before.get(disk.name);
    if (!old) continue;
    readBytesPerSecond += ratePerSecond(old.readBytes, disk.readBytes, seconds);
    writeBytesPerSecond += ratePerSecond(
      old.writtenBytes,
      disk.writtenBytes,
      seconds,
    );
  }
  return { readBytesPerSecond, writeBytesPerSecond };
}

/** Turns two raw samples into the rates and gauges the dashboard shows. */
export function buildSnapshot(
  previous: RawSample,
  current: RawSample,
): MetricSnapshot {
  const seconds = (current.at - previous.at) / 1000;
  const cpu = cpuUsage(previous.cpu.total, current.cpu.total);
  const interfaces = interfaceRates(
    previous.interfaces,
    current.interfaces,
    seconds,
  );
  return {
    at: current.at,
    intervalSeconds: roundToTenth(seconds),
    cpu: {
      percent: roundToTenth(cpu.percent),
      iowaitPercent: roundToTenth(cpu.iowaitPercent),
      stealPercent: roundToTenth(cpu.stealPercent),
      cores: coreUsage(previous.cpu.cores, current.cpu.cores).map(roundToTenth),
    },
    memory: current.memory,
    load: current.load,
    uptimeSeconds: current.uptimeSeconds,
    network: {
      rxBytesPerSecond: interfaces.reduce((s, i) => s + i.rxBytesPerSecond, 0),
      txBytesPerSecond: interfaces.reduce((s, i) => s + i.txBytesPerSecond, 0),
      interfaces,
    },
    diskIo: diskRates(previous.disks, current.disks, seconds),
    filesystems: current.filesystems.map((fs) => ({
      ...fs,
      usedPercent: roundToTenth(fs.usedPercent),
    })),
  };
}

/** The values stored in history for one snapshot. */
export function toHistoryValues(
  snapshot: MetricSnapshot,
): Record<HistoryMetric, number> {
  return {
    cpu: snapshot.cpu.percent,
    memory_used: snapshot.memory.usedBytes,
    swap_used: snapshot.memory.swapUsedBytes,
    load_1: snapshot.load.one,
    net_rx: snapshot.network.rxBytesPerSecond,
    net_tx: snapshot.network.txBytesPerSecond,
    disk_read: snapshot.diskIo.readBytesPerSecond,
    disk_write: snapshot.diskIo.writeBytesPerSecond,
  };
}
