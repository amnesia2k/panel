/** Memory and swap, in bytes. */
export interface MemoryUsage {
  totalBytes: number;
  /** What programs can still get without swapping (MemAvailable). */
  availableBytes: number;
  /** total − available: the same "used" that `free` and htop show. */
  usedBytes: number;
  swapTotalBytes: number;
  swapUsedBytes: number;
}

const KIB = 1024;

function readFields(text: string): Map<string, number> {
  const fields = new Map<string, number>();
  for (const line of text.split('\n')) {
    const match = /^(\w+(?:\(\w+\))?):\s+(\d+)/.exec(line);
    if (match) fields.set(match[1]!, Number(match[2]) * KIB);
  }
  return fields;
}

/** Parses /proc/meminfo. Undefined if MemTotal is missing. */
export function parseMeminfo(text: string): MemoryUsage | undefined {
  const fields = readFields(text);
  const total = fields.get('MemTotal');
  if (total === undefined) return undefined;
  // MemAvailable exists since Linux 3.14 (every supported distro); the
  // fallback only keeps old or odd kernels from reporting nonsense.
  const available =
    fields.get('MemAvailable') ??
    (fields.get('MemFree') ?? 0) +
      (fields.get('Buffers') ?? 0) +
      (fields.get('Cached') ?? 0);
  const swapTotal = fields.get('SwapTotal') ?? 0;
  const swapFree = fields.get('SwapFree') ?? 0;
  return {
    totalBytes: total,
    availableBytes: Math.min(available, total),
    usedBytes: Math.max(0, total - available),
    swapTotalBytes: swapTotal,
    swapUsedBytes: Math.max(0, swapTotal - swapFree),
  };
}
