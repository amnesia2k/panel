const BYTE_UNITS = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"] as const;
const KIB = 1024;

/**
 * "512 B", "1.5 KiB", "12 GiB". Binary units, because that is what the kernel
 * counts in and what `free -h` and `df -h` show, so numbers match the terminal.
 * One decimal below 10, none above: precise enough without jitter.
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "–";
  let value = bytes;
  let unit = 0;
  while (value >= KIB && unit < BYTE_UNITS.length - 1) {
    value /= KIB;
    unit++;
  }
  const digits = unit === 0 || value >= 10 ? 0 : 1;
  return `${value.toFixed(digits)} ${BYTE_UNITS[unit]}`;
}

/** "1.2 MiB/s" */
export function formatRate(bytesPerSecond: number): string {
  return `${formatBytes(bytesPerSecond)}/s`;
}

/** "12.3%"; whole numbers drop the decimal ("100%"). */
export function formatPercent(percent: number): string {
  if (!Number.isFinite(percent)) return "–";
  const rounded = Math.round(percent * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}%`;
}

/** Load averages to two decimals, like `uptime`. */
export function formatLoad(load: number): string {
  return load.toFixed(2);
}

/** "14:05" for chart axes and tooltips, in the viewer's time zone. */
export function formatClock(ms: number, withSeconds = false, withDate = false): string {
  const options: Intl.DateTimeFormatOptions = {
    hour: "2-digit",
    minute: "2-digit",
    ...(withSeconds ? { second: "2-digit" } : {}),
  };
  if (withDate) return new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", ...options });
  return new Date(ms).toLocaleTimeString(undefined, options);
}

/** Usage levels for meters. The label always says it too; colour only backs it up. */
export const USAGE_LEVELS = ["normal", "high", "critical"] as const;
export type UsageLevel = (typeof USAGE_LEVELS)[number];

/** Above these, a disk or memory meter turns amber, then red. */
const HIGH_USAGE_PERCENT = 80;
const CRITICAL_USAGE_PERCENT = 90;

export function usageLevel(percent: number): UsageLevel {
  if (percent >= CRITICAL_USAGE_PERCENT) return "critical";
  if (percent >= HIGH_USAGE_PERCENT) return "high";
  return "normal";
}
