import {
  parseMounts,
  selectFilesystems,
  toFilesystemUsage,
  type FsStats,
} from './filesystems';

const EXT4_MAGIC = 0xef53;
const TMPFS_MAGIC = 0x01021994;

/** A server with / on sda1, /home on sda2, snaps, Docker and the sandbox's /home cover. */
const MOUNTS = `sysfs /sys sysfs rw,nosuid,nodev,noexec,relatime 0 0
proc /proc proc rw,nosuid,nodev,noexec,relatime 0 0
/dev/sda1 / ext4 rw,relatime 0 0
tmpfs /run tmpfs rw,nosuid,nodev 0 0
/dev/sda2 /home ext4 rw,relatime 0 0
/dev/loop0 /snap/core22/1234 squashfs ro,nodev,relatime 0 0
overlay /var/lib/docker/overlay2/abc/merged overlay rw,relatime 0 0
/dev/sda1 /var/lib/docker ext4 rw,relatime 0 0
/dev/sdb1 /mnt/backup\\040disk xfs rw,relatime 0 0
server:/export /mnt/nfs nfs4 rw,relatime 0 0
tmpfs /home tmpfs ro,nosuid,nodev,noexec,mode=000 0 0
`;

function stats(overrides: Partial<FsStats> = {}): FsStats {
  return {
    type: EXT4_MAGIC,
    blockSize: 4096,
    blocks: 1000,
    blocksFree: 300,
    blocksAvailable: 250,
    ...overrides,
  };
}

describe('filesystems', () => {
  it('decodes octal escapes in mount paths', () => {
    const backup = parseMounts(MOUNTS).find((m) => m.device === '/dev/sdb1');
    expect(backup?.mount).toBe('/mnt/backup disk');
  });

  it('keeps one local disk filesystem per device', () => {
    const selected = selectFilesystems(parseMounts(MOUNTS));
    expect(selected.map((m) => m.mount)).toEqual(['/', '/mnt/backup disk']);
  });

  it('drops a mount covered by a later one (the sandbox over /home)', () => {
    const selected = selectFilesystems(parseMounts(MOUNTS));
    expect(selected.some((m) => m.mount === '/home')).toBe(false);
  });

  it('never lists network filesystems, which can hang statfs', () => {
    const selected = selectFilesystems(parseMounts(MOUNTS));
    expect(selected.some((m) => m.type.startsWith('nfs'))).toBe(false);
  });

  it('computes used percent the way df does, leaving out the root reserve', () => {
    const usage = toFilesystemUsage(
      { device: '/dev/sda1', mount: '/', type: 'ext4' },
      stats(),
    );
    expect(usage).toMatchObject({
      totalBytes: 1000 * 4096,
      usedBytes: 700 * 4096,
      availableBytes: 250 * 4096,
    });
    expect(usage?.usedPercent).toBeCloseTo((700 / 950) * 100);
  });

  it('skips a disk mount that statfs reports as tmpfs (hidden by the sandbox)', () => {
    const usage = toFilesystemUsage(
      { device: '/dev/sda2', mount: '/home', type: 'ext4' },
      stats({ type: TMPFS_MAGIC }),
    );
    expect(usage).toBeUndefined();
  });
});
