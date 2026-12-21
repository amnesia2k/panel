import type { NetworkInterfaceInfo } from 'node:os';
import type { FsStats } from '../domain/filesystems';
import type { SystemSource } from '../providers/system-source.interface';
import { ProcessesService } from './processes.service';
import { ProcReaderService } from './proc-reader.service';

/** A fake /proc whose files tests rewrite between readings. */
class FakeProc implements SystemSource {
  files = new Map<string, string>();

  readText(path: string): string | undefined {
    return this.files.get(path);
  }

  listDir(path: string): string[] {
    const prefix = `${path}/`;
    const names = new Set<string>();
    for (const file of this.files.keys()) {
      if (file.startsWith(prefix))
        names.add(file.slice(prefix.length).split('/')[0]!);
    }
    return [...names];
  }

  statfs(): FsStats | undefined {
    return undefined;
  }

  networkInterfaces(): Record<string, NetworkInterfaceInfo[] | undefined> {
    return {};
  }

  /** Two cores; `ticks` is the machine's total across both. */
  setCpu(ticks: number): void {
    const half = ticks / 2;
    this.files.set(
      '/proc/stat',
      `cpu  ${ticks} 0 0 0\ncpu0 ${half} 0 0 0\ncpu1 ${half} 0 0 0\n`,
    );
  }

  setProcess(
    pid: number,
    name: string,
    uid: number,
    ticks: number,
    rssKib: number,
  ): void {
    this.files.set(
      `/proc/${pid}/stat`,
      `${pid} (${name}) S 1 1 1 0 -1 0 0 0 0 0 ${ticks} 0 0 0 20 0 1 0 1 1 1`,
    );
    this.files.set(
      `/proc/${pid}/status`,
      `Name:\t${name}\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\nVmRSS:\t${rssKib} kB\n`,
    );
    this.files.set(`/proc/${pid}/cmdline`, `${name}\0--serve\0`);
  }
}

function setup() {
  const proc = new FakeProc();
  proc.files.set('/proc/meminfo', 'MemTotal: 1000 kB\nMemAvailable: 500 kB\n');
  proc.files.set('/proc/mounts', 'proc /proc proc rw,nosuid 0 0\n');
  proc.files.set(
    '/etc/passwd',
    'root:x:0:0::/root:/bin/bash\nwww:x:33:33::/var/www:/bin/sh\n',
  );
  proc.setCpu(0);
  proc.setProcess(1, 'systemd', 0, 0, 100);
  proc.setProcess(200, 'nginx', 33, 0, 400);

  const reader = new ProcReaderService(proc);
  let now = 0;
  reader.now = () => now;
  const service = new ProcessesService(proc, reader);
  // The baseline pause: the machine moves on while the service waits.
  service.wait = () => {
    now += 500;
    proc.setCpu(200); // 100 ticks per core passed
    proc.setProcess(200, 'nginx', 33, 50, 400);
    return Promise.resolve();
  };
  return { proc, service, advance: (ms: number) => (now += ms) };
}

describe('ProcessesService', () => {
  it('measures CPU against a fresh baseline on the first request', async () => {
    const { service } = setup();
    const list = await service.list('cpu', 10);
    expect(list.total).toBe(2);
    expect(list.restricted).toBe(false);
    expect(list.processes[0]).toMatchObject({
      pid: 200,
      name: 'nginx',
      user: 'www',
      cpuPercent: 50,
      memoryBytes: 400 * 1024,
      memoryPercent: 40,
      command: 'nginx --serve',
    });
  });

  it('reuses the last reading as the baseline while it is fresh', async () => {
    const { proc, service, advance } = setup();
    await service.list('cpu', 10);
    service.wait = () => Promise.reject(new Error('should not wait'));
    advance(2_000);
    proc.setCpu(400);
    proc.setProcess(1, 'systemd', 0, 100, 100);
    const list = await service.list('cpu', 1);
    expect(list.processes.map((p) => p.name)).toEqual(['systemd']);
    expect(list.processes[0]?.cpuPercent).toBe(100);
  });

  it('skips processes that exit or hide mid-read', async () => {
    const { proc, service } = setup();
    proc.files.delete('/proc/1/status');
    const list = await service.list('memory', 10);
    expect(list.processes.map((p) => p.pid)).toEqual([200]);
  });

  it('flags a partial list when /proc hides other users', async () => {
    const { proc, service } = setup();
    proc.files.set('/proc/mounts', 'proc /proc proc rw,hidepid=2 0 0\n');
    expect((await service.list('cpu', 10)).restricted).toBe(true);
  });

  it('shares one reading between concurrent requests', async () => {
    const { proc, service } = setup();
    const read = jest.spyOn(proc, 'listDir');
    await Promise.all([service.list('cpu', 5), service.list('memory', 5)]);
    // One baseline plus one reading: two walks of /proc, not four.
    expect(read.mock.calls.filter(([p]) => p === '/proc')).toHaveLength(2);
  });
});
