import {
  formatCommand,
  isProcRestricted,
  parsePasswd,
  parseProcessStat,
  parseProcessStatus,
  processCpuPercent,
  sortProcesses,
  type ProcessInfo,
} from './processes';

// utime is the 14th field and stime the 15th (man 5 proc).
const STAT =
  '1234 (node) S 1 1234 1234 0 -1 4194560 500 0 0 0 150 50 0 0 20 0 11 0 100 1000000 5000';

describe('process parsing', () => {
  it('reads pid, name, state and CPU ticks', () => {
    expect(parseProcessStat(STAT)).toEqual({
      pid: 1234,
      name: 'node',
      state: 'S',
      cpuTicks: 200,
    });
  });

  it('keeps names that contain spaces and parentheses', () => {
    const odd = STAT.replace('(node)', '(my (odd) app)');
    expect(parseProcessStat(odd)?.name).toBe('my (odd) app');
    expect(parseProcessStat(odd)?.cpuTicks).toBe(200);
  });

  it('reads the owner and resident memory from status', () => {
    const status =
      'Name:\tnode\nUid:\t1000\t1000\t1000\t1000\nVmRSS:\t  20480 kB\n';
    expect(parseProcessStatus(status)).toEqual({
      uid: 1000,
      rssBytes: 20480 * 1024,
    });
  });

  it('gives kernel threads zero memory', () => {
    expect(parseProcessStatus('Name:\tkthreadd\nUid:\t0\t0\t0\t0\n')).toEqual({
      uid: 0,
      rssBytes: 0,
    });
  });

  it('maps uids to names, first entry winning', () => {
    const names = parsePasswd(
      'root:x:0:0:root:/root:/bin/bash\nalice:x:1000:1000::/home/alice:/bin/bash\ntoor:x:0:0::/:/bin/sh\n',
    );
    expect(names.get(0)).toBe('root');
    expect(names.get(1000)).toBe('alice');
  });

  it('shows NUL-separated arguments as one line, and kernel threads in brackets', () => {
    expect(formatCommand('node\0dist/main.js\0', 'node', 100)).toBe(
      'node dist/main.js',
    );
    expect(formatCommand('', 'kworker/0:1', 100)).toBe('[kworker/0:1]');
    expect(formatCommand('a'.repeat(20), 'a', 10)).toHaveLength(10);
  });
});

describe('hidepid', () => {
  it.each([
    ['proc /proc proc rw,nosuid,hidepid=2 0 0', true],
    ['proc /proc proc rw,nosuid,hidepid=invisible 0 0', true],
    ['proc /proc proc rw,nosuid,hidepid=0 0 0', false],
    ['proc /proc proc rw,nosuid,nodev 0 0', false],
  ])('%s → restricted %s', (line, restricted) => {
    expect(isProcRestricted(`${line}\n`)).toBe(restricted);
  });
});

describe('process CPU percent', () => {
  const window = { totalTicks: 400, cpuCount: 2 }; // 200 ticks passed per core

  it('is like top: one busy core reads 100', () => {
    expect(processCpuPercent(1000, 1200, window)).toBe(100);
  });

  it('counts a new process from zero', () => {
    expect(processCpuPercent(undefined, 50, window)).toBe(25);
  });

  it('is zero when nothing was measured', () => {
    expect(processCpuPercent(5, 5, window)).toBe(0);
    expect(processCpuPercent(0, 5, { totalTicks: 0, cpuCount: 2 })).toBe(0);
  });
});

describe('sortProcesses', () => {
  const row = (pid: number, cpu: number, memory: number): ProcessInfo => ({
    pid,
    name: `p${pid}`,
    user: 'root',
    state: 'S',
    cpuPercent: cpu,
    memoryBytes: memory,
    memoryPercent: 0,
    command: '',
  });
  const rows = [row(3, 5, 100), row(1, 50, 10), row(2, 5, 900)];

  it('puts the busiest first, ties by pid', () => {
    expect(sortProcesses(rows, 'cpu').map((r) => r.pid)).toEqual([1, 2, 3]);
  });

  it('sorts by memory', () => {
    expect(sortProcesses(rows, 'memory').map((r) => r.pid)).toEqual([2, 3, 1]);
  });
});
