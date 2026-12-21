/** Run-queue averages over 1, 5 and 15 minutes. */
export interface LoadAverage {
  one: number;
  five: number;
  fifteen: number;
}

/** Parses /proc/loadavg ("0.42 0.30 0.25 1/123 4567"). */
export function parseLoadavg(text: string): LoadAverage | undefined {
  const match = /^(\d+\.\d+)\s+(\d+\.\d+)\s+(\d+\.\d+)/.exec(text.trim());
  if (!match) return undefined;
  return {
    one: Number(match[1]),
    five: Number(match[2]),
    fifteen: Number(match[3]),
  };
}

/** Parses /proc/uptime ("12345.67 45678.90"): seconds since boot. */
export function parseUptime(text: string): number | undefined {
  const match = /^\d+(?:\.\d+)?/.exec(text.trim());
  return match ? Math.floor(Number(match[0])) : undefined;
}
