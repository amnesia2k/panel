/** Cumulative reads and writes of one block device since boot, in bytes. */
export interface DiskCounters {
  name: string;
  readBytes: number;
  writtenBytes: number;
}

/** /proc/diskstats always counts in 512-byte sectors, whatever the disk uses. */
const SECTOR_BYTES = 512;
const NAME_FIELD = 2;
const SECTORS_READ_FIELD = 5;
const SECTORS_WRITTEN_FIELD = 9;

/** Parses /proc/diskstats ("   8  0 sda 1234 0 5678 ..."). */
export function parseDiskstats(text: string): DiskCounters[] {
  const disks: DiskCounters[] = [];
  for (const line of text.split('\n')) {
    const fields = line.trim().split(/\s+/);
    const name = fields[NAME_FIELD];
    const read = Number(fields[SECTORS_READ_FIELD]);
    const written = Number(fields[SECTORS_WRITTEN_FIELD]);
    if (!name || !Number.isFinite(read) || !Number.isFinite(written)) continue;
    disks.push({
      name,
      readBytes: read * SECTOR_BYTES,
      writtenBytes: written * SECTOR_BYTES,
    });
  }
  return disks;
}

/**
 * Devices stacked on other disks (LVM and dm-crypt as dm-*, software RAID as
 * md*) or not disks at all (loop, ram, zram, optical, floppy). Their I/O
 * reaches a real disk too, so counting them would count it twice.
 */
const NOT_COUNTED = /^(loop|ram|zram|dm-|md|sr|fd|nbd)/;

/**
 * Whole disks that count toward disk I/O. `wholeDisks` is the listing of
 * /sys/block, which has disks but not their partitions, so partition I/O
 * (already included in its disk's totals) is skipped.
 */
export function countedDisks(
  disks: readonly DiskCounters[],
  wholeDisks: ReadonlySet<string>,
): DiskCounters[] {
  return disks.filter(
    (disk) => wholeDisks.has(disk.name) && !NOT_COUNTED.test(disk.name),
  );
}
