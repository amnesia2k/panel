import type { MetricPoint } from '../domain/history-series';
import type { RawSample } from '../domain/metric-snapshot';
import {
  HISTORY_METRICS,
  HISTORY_RETENTION_MS,
  LOCAL_SERVER_ID,
  type HistoryMetric,
} from '../monitoring.constants';
import type { MetricsRepository } from '../repositories/metrics.repository';
import { MetricsSamplerService } from './metrics-sampler.service';
import type { ProcReaderService } from './proc-reader.service';

const T0 = 1_700_000_000_000;

/**
 * A machine whose CPU is busy for `busyShare` of every tick and whose eth0
 * receives 1000 bytes per second.
 */
class FakeMachine {
  at = T0;
  busyShare = 0.5;
  available = true;
  private busy = 0;
  private total = 0;

  advance(ms: number): void {
    this.at += ms;
    this.total += ms;
    this.busy += ms * this.busyShare;
  }

  read(): RawSample | undefined {
    if (!this.available) return undefined;
    const times = {
      busy: this.busy,
      idle: this.total - this.busy,
      iowait: 0,
      steal: 0,
      total: this.total,
    };
    return {
      at: this.at,
      cpu: { total: times, cores: [times] },
      memory: {
        totalBytes: 100,
        availableBytes: 40,
        usedBytes: 60,
        swapTotalBytes: 0,
        swapUsedBytes: 0,
      },
      load: { one: 1, five: 1, fifteen: 1 },
      uptimeSeconds: (this.at - T0) / 1000,
      interfaces: [{ name: 'eth0', rxBytes: this.at - T0, txBytes: 0 }],
      disks: [],
      filesystems: [],
    };
  }

  asReader(): ProcReaderService {
    return {
      read: () => this.read(),
      now: () => this.at,
    } as unknown as ProcReaderService;
  }
}

class MemoryMetrics implements MetricsRepository {
  points: MetricPoint[] = [];
  deletedBefore: number[] = [];

  insert(
    _serverId: string,
    ts: number,
    values: Readonly<Record<HistoryMetric, number>>,
  ): void {
    for (const metric of HISTORY_METRICS)
      this.points.push({ ts, metric, value: values[metric] });
  }

  findSince(serverId: string, since: number): MetricPoint[] {
    expect(serverId).toBe(LOCAL_SERVER_ID);
    return this.points.filter((p) => p.ts >= since);
  }

  deleteBefore(before: number): number {
    this.deletedBefore.push(before);
    return 0;
  }

  rollUp(): void {}

  findRollupsSince(): MetricPoint[] {
    return [];
  }

  deleteRollupsBefore(): number {
    return 0;
  }
}

function setup() {
  const machine = new FakeMachine();
  const history = new MemoryMetrics();
  const sampler = new MetricsSamplerService(machine.asReader(), history);
  return { machine, history, sampler };
}

/** Starts the sampler without its timer, so tests drive every tick. */
function start(sampler: MetricsSamplerService): void {
  sampler.onModuleInit();
  sampler.onModuleDestroy();
}

describe('MetricsSamplerService', () => {
  it('has no snapshot until it has two samples to compare', () => {
    const { machine, sampler } = setup();
    start(sampler);
    expect(sampler.isAvailable).toBe(true);
    expect(sampler.current()).toBeUndefined();

    machine.advance(2_000);
    sampler.tick();
    expect(sampler.current()?.cpu.percent).toBe(50);
    expect(sampler.current()?.network.rxBytesPerSecond).toBe(1000);
  });

  it('reports itself unavailable when /proc cannot be read', () => {
    const { machine, sampler } = setup();
    machine.available = false;
    start(sampler);
    expect(sampler.isAvailable).toBe(false);
    machine.advance(2_000);
    sampler.tick();
    expect(sampler.current()).toBeUndefined();
  });

  it('writes one history point a minute, averaged over the whole minute', () => {
    const { machine, history, sampler } = setup();
    start(sampler);
    // 30 live ticks: a CPU spike in the first 10 s, idle afterwards.
    for (let i = 0; i < 30; i++) {
      machine.busyShare = i < 5 ? 1 : 0;
      machine.advance(2_000);
      sampler.tick();
    }
    const cpuPoints = history.points.filter((p) => p.metric === 'cpu');
    expect(cpuPoints).toHaveLength(1);
    // 10 s of 60 s busy: the spike shows in history even though the last
    // live sample read 0 %.
    expect(cpuPoints[0]?.value).toBeCloseTo(16.7, 1);
    expect(sampler.current()?.cpu.percent).toBe(0);
  });

  it('prunes history older than the retention window', () => {
    const { machine, history, sampler } = setup();
    start(sampler);
    machine.advance(60_000);
    sampler.tick();
    expect(history.deletedBefore).toEqual([machine.at - HISTORY_RETENTION_MS]);
  });

  it('sends snapshots to subscribers until they unsubscribe', () => {
    const { machine, sampler } = setup();
    start(sampler);
    const seen: number[] = [];
    const unsubscribe = sampler.subscribe((s) => seen.push(s.at));
    machine.advance(2_000);
    sampler.tick();
    unsubscribe();
    machine.advance(2_000);
    sampler.tick();
    expect(seen).toEqual([T0 + 2_000]);
  });

  it('keeps sampling when a subscriber throws', () => {
    const { machine, sampler } = setup();
    start(sampler);
    const seen: number[] = [];
    sampler.subscribe(() => {
      throw new Error('broken socket');
    });
    sampler.subscribe((s) => seen.push(s.at));
    machine.advance(2_000);
    sampler.tick();
    expect(seen).toHaveLength(1);
  });
});

describe('MetricsSamplerService timing', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('samples every minute when idle and every 2 s while someone watches', () => {
    const { sampler } = setup();
    const tick = jest.spyOn(sampler, 'tick');
    sampler.onModuleInit();

    jest.advanceTimersByTime(2_000); // the quick second sample after startup
    expect(tick).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(30_000);
    expect(tick).toHaveBeenCalledTimes(1);

    const unsubscribe = sampler.subscribe(() => undefined);
    jest.advanceTimersByTime(6_000);
    expect(tick.mock.calls.length).toBeGreaterThanOrEqual(4);

    unsubscribe();
    const count = tick.mock.calls.length;
    jest.advanceTimersByTime(30_000);
    expect(tick.mock.calls.length).toBe(count + 1);
    sampler.onModuleDestroy();
  });
});
