import { serverAddresses } from './addresses';
import { alignSeries } from './history-series';
import {
  buildSnapshot,
  ratePerSecond,
  toHistoryValues,
  type RawSample,
} from './metric-snapshot';
import { parseOsRelease } from './os-release';

function sample(at: number, overrides: Partial<RawSample> = {}): RawSample {
  const times = { busy: 0, idle: 0, iowait: 0, steal: 0, total: 0 };
  return {
    at,
    cpu: { total: times, cores: [times] },
    memory: {
      totalBytes: 1000,
      availableBytes: 400,
      usedBytes: 600,
      swapTotalBytes: 0,
      swapUsedBytes: 0,
    },
    load: { one: 0.5, five: 0.4, fifteen: 0.3 },
    uptimeSeconds: 100,
    interfaces: [],
    disks: [],
    filesystems: [],
    ...overrides,
  };
}

describe('buildSnapshot', () => {
  it('turns counters into per-second rates over the interval', () => {
    const before = sample(0, {
      interfaces: [{ name: 'eth0', rxBytes: 1000, txBytes: 0 }],
      disks: [{ name: 'sda', readBytes: 0, writtenBytes: 0 }],
    });
    const after = sample(2000, {
      interfaces: [{ name: 'eth0', rxBytes: 5000, txBytes: 2000 }],
      disks: [{ name: 'sda', readBytes: 8192, writtenBytes: 4096 }],
    });
    const snapshot = buildSnapshot(before, after);
    expect(snapshot.intervalSeconds).toBe(2);
    expect(snapshot.network).toMatchObject({
      rxBytesPerSecond: 2000,
      txBytesPerSecond: 1000,
    });
    expect(snapshot.diskIo).toEqual({
      readBytesPerSecond: 4096,
      writeBytesPerSecond: 2048,
    });
  });

  it('leaves out an interface that appeared since the last sample', () => {
    const after = sample(1000, {
      interfaces: [{ name: 'eth1', rxBytes: 9e9, txBytes: 9e9 }],
    });
    expect(buildSnapshot(sample(0), after).network.interfaces).toEqual([]);
  });

  it('stores the same numbers the dashboard shows', () => {
    const values = toHistoryValues(buildSnapshot(sample(0), sample(60_000)));
    expect(values.memory_used).toBe(600);
    expect(values.load_1).toBe(0.5);
  });
});

describe('ratePerSecond', () => {
  it('reads a counter reset as zero, not a negative spike', () => {
    expect(ratePerSecond(5000, 10, 2)).toBe(0);
  });
});

describe('alignSeries', () => {
  it('builds one time axis with a column per metric, null where missing', () => {
    const aligned = alignSeries(
      [
        { ts: 1, metric: 'cpu', value: 10 },
        { ts: 1, metric: 'net_rx', value: 5 },
        { ts: 2, metric: 'cpu', value: 20 },
      ],
      ['cpu', 'net_rx'],
    );
    expect(aligned.timestamps).toEqual([1, 2]);
    expect(aligned.series.cpu).toEqual([10, 20]);
    expect(aligned.series.net_rx).toEqual([5, null]);
  });
});

describe('serverAddresses', () => {
  it('lists public addresses first and skips loopback and Docker bridges', () => {
    const addresses = serverAddresses(
      {
        lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
        eth0: [
          { address: '10.0.0.5', family: 'IPv4', internal: false },
          { address: '203.0.113.10', family: 'IPv4', internal: false },
          { address: '2a01:4f8::1', family: 'IPv6', internal: false },
          { address: 'fe80::1', family: 'IPv6', internal: false },
        ],
        docker0: [{ address: '172.17.0.1', family: 'IPv4', internal: false }],
      },
      new Set(['docker0']),
    );
    expect(addresses).toEqual([
      { address: '203.0.113.10', family: 4, isPublic: true },
      { address: '2a01:4f8::1', family: 6, isPublic: true },
      { address: '10.0.0.5', family: 4, isPublic: false },
      { address: 'fe80::1', family: 6, isPublic: false },
    ]);
  });
});

describe('parseOsRelease', () => {
  it('reads quoted and unquoted values', () => {
    const fields = parseOsRelease(
      'PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"\nID=debian\n# comment\n',
    );
    expect(fields.get('PRETTY_NAME')).toBe('Debian GNU/Linux 12 (bookworm)');
    expect(fields.get('ID')).toBe('debian');
  });
});
