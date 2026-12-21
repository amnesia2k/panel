/** One line of /proc/self/mounts. */
export interface MountEntry {
  device: string;
  mount: string;
  type: string;
}

/** What statfs(2) reports, in the units it uses. */
export interface FsStats {
  /** Filesystem magic number (f_type). */
  type: number;
  blockSize: number;
  blocks: number;
  blocksFree: number;
  blocksAvailable: number;
}

/** Space on one mounted filesystem, in bytes. */
export interface FilesystemUsage {
  mount: string;
  device: string;
  type: string;
  totalBytes: number;
  usedBytes: number;
  /** Free space ordinary users may use (root keeps a reserve on ext4). */
  availableBytes: number;
  /** used / (used + available), the way `df` computes Use%. */
  usedPercent: number;
}

/**
 * Local disk filesystems only. Pseudo filesystems (tmpfs, overlay, squashfs
 * snaps, proc, cgroup) are not disk space a person manages. Network
 * filesystems (NFS, CIFS) are left out on purpose: statfs on a dead NFS
 * server blocks forever and would freeze the sampler.
 */
const LOCAL_FILESYSTEM_TYPES: ReadonlySet<string> = new Set([
  'ext2',
  'ext3',
  'ext4',
  'xfs',
  'btrfs',
  'zfs',
  'f2fs',
  'jfs',
  'reiserfs',
  'bcachefs',
  'vfat',
  'exfat',
  'ntfs',
  'ntfs3',
  'fuseblk',
]);

/** f_type of tmpfs and ramfs, which can hide a real mount (see readUsage). */
const TMPFS_MAGIC = 0x01021994;
const RAMFS_MAGIC = 0x858458f6;

/** Mount paths escape spaces, tabs, newlines and backslashes as octal (\040). */
function unescapeMountField(field: string): string {
  return field.replace(/\\([0-7]{3})/g, (_, octal: string) =>
    String.fromCharCode(parseInt(octal, 8)),
  );
}

/** Parses /proc/self/mounts ("device mount type options 0 0"). */
export function parseMounts(text: string): MountEntry[] {
  const entries: MountEntry[] = [];
  for (const line of text.split('\n')) {
    const [device, mount, type] = line.split(' ');
    if (!device || !mount || !type) continue;
    entries.push({
      device: unescapeMountField(device),
      mount: unescapeMountField(mount),
      type,
    });
  }
  return entries;
}

/**
 * The filesystems worth showing, one per disk.
 *
 * - Only the last mount on a path counts: it hides the ones below it. The
 *   API's systemd sandbox mounts an empty, inaccessible tmpfs over /home
 *   (ProtectHome=yes), and that must not be reported as the real /home.
 * - One entry per device: bind mounts and btrfs subvolumes show the same
 *   space several times. The shortest mount path is kept ("/" over "/srv").
 */
export function selectFilesystems(
  entries: readonly MountEntry[],
): MountEntry[] {
  const topByMount = new Map<string, MountEntry>();
  for (const entry of entries) topByMount.set(entry.mount, entry);

  const byDevice = new Map<string, MountEntry>();
  for (const entry of topByMount.values()) {
    if (!LOCAL_FILESYSTEM_TYPES.has(entry.type)) continue;
    const seen = byDevice.get(entry.device);
    if (!seen || entry.mount.length < seen.mount.length)
      byDevice.set(entry.device, entry);
  }
  return [...byDevice.values()].sort((a, b) => a.mount.localeCompare(b.mount));
}

/**
 * Space on a mount, or undefined when statfs sees a tmpfs where the mount
 * table promised a disk filesystem (a sandbox mount the list missed).
 */
export function toFilesystemUsage(
  entry: MountEntry,
  stats: FsStats,
): FilesystemUsage | undefined {
  if (stats.type === TMPFS_MAGIC || stats.type === RAMFS_MAGIC)
    return undefined;
  const totalBytes = stats.blocks * stats.blockSize;
  const usedBytes = (stats.blocks - stats.blocksFree) * stats.blockSize;
  const availableBytes = stats.blocksAvailable * stats.blockSize;
  const usable = usedBytes + availableBytes;
  return {
    mount: entry.mount,
    device: entry.device,
    type: entry.type,
    totalBytes,
    usedBytes,
    availableBytes,
    usedPercent: usable > 0 ? (usedBytes / usable) * 100 : 0,
  };
}
