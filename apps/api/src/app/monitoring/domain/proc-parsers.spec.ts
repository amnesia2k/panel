import { coreUsage, cpuUsage, parseProcStat } from './cpu';
import { countedDisks, parseDiskstats } from './disk-io';
import { parseLoadavg, parseUptime } from './load';
import { parseMeminfo } from './memory';
import { countedInterfaces, parseNetDev } from './network';

const PROC_STAT = `cpu  1000 50 300 8000 100 0 20 30 0 0
cpu0 500 25 150 4000 50 0 10 15 0 0
cpu1 500 25 150 4000 50 0 10 15 0 0
intr 123456 0 0
ctxt 987654
btime 1700000000
`;

const MEMINFO = `MemTotal:        2000000 kB
MemFree:          300000 kB
MemAvailable:     800000 kB
Buffers:           50000 kB
Cached:           400000 kB
SwapCached:            0 kB
Active(anon):     100000 kB
SwapTotal:       1000000 kB
SwapFree:         750000 kB
`;

const NET_DEV = `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo:  5000      50    0    0    0     0          0         0     5000      50    0    0    0     0       0          0
  eth0:1000000    900    0    0    0     0          0         0   200000     800    0    0    0     0       0          0
docker0:  3000     30    0    0    0     0          0         0     4000      40    0    0    0     0       0          0
`;

const DISKSTATS = `   7       0 loop0 10 0 200 0 0 0 0 0 0 0 0
   8       0 sda 100 0 2000 50 80 0 4000 60 0 100 110
   8       1 sda1 90 0 1800 40 70 0 3600 50 0 90 90
 253       0 dm-0 50 0 1000 20 30 0 900 20 0 40 40
 259       0 nvme0n1 10 0 100 5 20 0 300 10 0 15 15
`;

describe('/proc/stat', () => {
  it('reads the total and per-core counters, leaving guest time out', () => {
    const cpu = parseProcStat(PROC_STAT);
    expect(cpu?.cores).toHaveLength(2);
    // user nice system idle iowait irq softirq steal = 9500
    expect(cpu?.total).toEqual({
      busy: 1400,
      idle: 8000,
      iowait: 100,
      steal: 30,
      total: 9500,
    });
  });

  it('is undefined without the total line', () => {
    expect(parseProcStat('intr 1 2 3\n')).toBeUndefined();
  });

  it('measures busy, iowait and steal time between two readings', () => {
    const before = parseProcStat(PROC_STAT)!.total;
    const after = {
      ...before,
      busy: before.busy + 250,
      iowait: before.iowait + 50,
      steal: before.steal + 10,
      total: before.total + 1000,
    };
    expect(cpuUsage(before, after)).toEqual({
      percent: 25,
      iowaitPercent: 5,
      stealPercent: 1,
    });
  });

  it('reads zero, not NaN, when no time passed', () => {
    const times = parseProcStat(PROC_STAT)!.total;
    expect(cpuUsage(times, times).percent).toBe(0);
  });

  it('reports only cores present in both readings after a core goes offline', () => {
    const cpu = parseProcStat(PROC_STAT)!;
    expect(coreUsage(cpu.cores, cpu.cores.slice(0, 1))).toHaveLength(1);
  });
});

describe('/proc/meminfo', () => {
  it('counts used memory as total minus available, like free and htop', () => {
    expect(parseMeminfo(MEMINFO)).toEqual({
      totalBytes: 2000000 * 1024,
      availableBytes: 800000 * 1024,
      usedBytes: 1200000 * 1024,
      swapTotalBytes: 1000000 * 1024,
      swapUsedBytes: 250000 * 1024,
    });
  });

  it('estimates available memory on kernels without MemAvailable', () => {
    const old = MEMINFO.replace(/^MemAvailable.*\n/m, '');
    expect(parseMeminfo(old)?.availableBytes).toBe(750000 * 1024);
  });

  it('is undefined without MemTotal', () => {
    expect(parseMeminfo('MemFree: 1 kB\n')).toBeUndefined();
  });
});

describe('/proc/loadavg and /proc/uptime', () => {
  it('reads the three load averages', () => {
    expect(parseLoadavg('0.42 0.30 0.25 1/123 4567\n')).toEqual({
      one: 0.42,
      five: 0.3,
      fifteen: 0.25,
    });
  });

  it('reads whole seconds since boot', () => {
    expect(parseUptime('12345.67 45678.90\n')).toBe(12345);
  });

  it('rejects garbage', () => {
    expect(parseLoadavg('nope')).toBeUndefined();
    expect(parseUptime('')).toBeUndefined();
  });
});

describe('/proc/net/dev', () => {
  it('reads byte counters, including names glued to their numbers', () => {
    expect(parseNetDev(NET_DEV)).toEqual([
      { name: 'lo', rxBytes: 5000, txBytes: 5000 },
      { name: 'eth0', rxBytes: 1000000, txBytes: 200000 },
      { name: 'docker0', rxBytes: 3000, txBytes: 4000 },
    ]);
  });

  it('counts real interfaces only, not loopback or virtual bridges', () => {
    const counted = countedInterfaces(
      parseNetDev(NET_DEV),
      new Set(['lo', 'docker0']),
    );
    expect(counted.map((i) => i.name)).toEqual(['eth0']);
  });

  it('on a container VPS, where every interface is virtual, counts all but the container plumbing', () => {
    const counted = countedInterfaces(
      parseNetDev(NET_DEV),
      new Set(['lo', 'eth0', 'docker0']),
    );
    expect(counted.map((i) => i.name)).toEqual(['eth0']);
  });
});

describe('/proc/diskstats', () => {
  it('converts sectors to bytes', () => {
    const sda = parseDiskstats(DISKSTATS).find((d) => d.name === 'sda');
    expect(sda).toEqual({
      name: 'sda',
      readBytes: 2000 * 512,
      writtenBytes: 4000 * 512,
    });
  });

  it('counts whole disks only, never partitions, loops or LVM volumes', () => {
    const wholeDisks = new Set(['loop0', 'sda', 'dm-0', 'nvme0n1']);
    const counted = countedDisks(parseDiskstats(DISKSTATS), wholeDisks);
    expect(counted.map((d) => d.name)).toEqual(['sda', 'nvme0n1']);
  });
});
