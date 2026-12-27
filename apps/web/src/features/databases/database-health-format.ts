import type { HealthFigure } from "./database-health-contracts";

const KB = 1024;
const UNITS = ["B", "KB", "MB", "GB", "TB"];

/** 1536 → "1.5 KB"; database sizes reach terabytes, unlike log lines. */
export function formatSize(bytes: number | null): string {
  if (bytes === null) return "—";
  let value = bytes;
  let unit = 0;
  while (value >= KB && unit < UNITS.length - 1) {
    value /= KB;
    unit += 1;
  }
  return unit === 0 ? `${value} B` : `${value.toFixed(1)} ${UNITS[unit]}`;
}

/** 93784 → "1 d 2 h"; the two largest parts are enough to read at a glance. */
export function formatAge(seconds: number | null): string {
  if (seconds === null) return "—";
  const s = Math.max(0, Math.floor(seconds));
  const parts: Array<[number, string]> = [
    [Math.floor(s / 86_400), "d"],
    [Math.floor((s % 86_400) / 3_600), "h"],
    [Math.floor((s % 3_600) / 60), "min"],
    [s % 60, "s"],
  ];
  const first = parts.findIndex(([n]) => n > 0);
  if (first === -1) return "0 s";
  return parts
    .slice(first, first + 2)
    .filter(([n]) => n > 0)
    .map(([n, u]) => `${n} ${u}`)
    .join(" ");
}

export function formatFigure(figure: HealthFigure): string {
  const { value, unit } = figure;
  if (value === null) return "—";
  if (typeof value === "string") return value;
  switch (unit) {
    case "percent":
      return `${value.toFixed(value >= 99.995 ? 0 : 2)}%`;
    case "bytes":
      return formatSize(value);
    case "seconds":
      return formatAge(value);
    default:
      return value.toLocaleString("en-US");
  }
}

/** Milliseconds as the slow-query table shows them. */
export function formatMs(ms: number): string {
  if (ms >= 60_000) return formatAge(ms / 1000);
  if (ms >= 1_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${ms.toFixed(ms < 10 ? 2 : 0)} ms`;
}

/** Connections in use as a share of the limit: warn from 80%, when new logins start to risk refusal. */
export function connectionsShare(used: number, max: number | null): { percent: number | null; warn: boolean } {
  if (max === null || max <= 0) return { percent: null, warn: false };
  const percent = Math.round((used / max) * 100);
  return { percent, warn: percent >= 80 };
}
