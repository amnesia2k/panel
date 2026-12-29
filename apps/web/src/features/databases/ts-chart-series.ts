import type { Cell } from "./databases-contracts";

/**
 * Turns a time-series query result (a table) into lines to chart. Two
 * shapes come back:
 *
 * - Flux's long form: one row per point, with `_time`, `_value`, `_field`
 *   and the tags as columns. Each distinct field and tag set is a line.
 * - InfluxQL's wide form: `time` plus one column per field. Each numeric
 *   column is a line.
 */

/** The chart has two validated series colours (styles.css); more lines would need validating first. */
export const MAX_CHART_SERIES = 2;

/** Flux's own bookkeeping columns: never a tag, never a line. */
const FLUX_META = new Set(["result", "table", "_start", "_stop", "_time", "_value", "_field", "_measurement"]);

export interface ChartLine {
  label: string;
  /** One value per entry of ChartData.times; null where the line has no point. */
  values: (number | null)[];
}

export interface ChartData {
  /** ms since epoch, oldest first. */
  times: number[];
  lines: ChartLine[];
  /** Lines left out past MAX_CHART_SERIES, so the page can say so. */
  omitted: number;
}

function timeOf(cell: Cell | undefined): number | undefined {
  if (typeof cell === "number") return Number.isFinite(cell) ? cell : undefined;
  if (typeof cell !== "string") return undefined;
  const ms = Date.parse(cell);
  return Number.isNaN(ms) ? undefined : ms;
}

function numberOf(cell: Cell | undefined): number | undefined {
  if (typeof cell === "number") return Number.isFinite(cell) ? cell : undefined;
  if (typeof cell !== "string" || cell.trim() === "") return undefined;
  const n = Number(cell);
  return Number.isFinite(n) ? n : undefined;
}

/** The lines in a result, or undefined when it has no time column or nothing numeric to draw. */
export function chartSeries(columns: readonly string[], rows: readonly (readonly Cell[])[]): ChartData | undefined {
  const timeAt = columns.includes("_time") ? columns.indexOf("_time") : columns.indexOf("time");
  if (timeAt === -1) return undefined;
  const valueAt = columns.indexOf("_value");
  // Each line's points, in the order lines first appear.
  const byLine = new Map<string, Map<number, number>>();
  const add = (label: string, ts: number, value: number) => {
    const points = byLine.get(label) ?? new Map<number, number>();
    points.set(ts, value);
    byLine.set(label, points);
  };

  if (valueAt !== -1) {
    const fieldAt = columns.indexOf("_field");
    const measurementAt = columns.indexOf("_measurement");
    const tagAt = columns.map((c, i) => (FLUX_META.has(c) ? -1 : i)).filter((i) => i !== -1);
    for (const row of rows) {
      const ts = timeOf(row[timeAt]);
      const value = numberOf(row[valueAt]);
      if (ts === undefined || value === undefined) continue;
      const name = [row[measurementAt], row[fieldAt]].filter((v) => typeof v === "string" && v !== "").join(" ");
      const tags = tagAt
        .map((i) => (row[i] === null || row[i] === undefined || row[i] === "" ? "" : `${columns[i] ?? ""}=${String(row[i])}`))
        .filter((t) => t !== "")
        .join(", ");
      add([name || "_value", tags ? `(${tags})` : ""].filter(Boolean).join(" "), ts, value);
    }
  } else {
    for (const row of rows) {
      const ts = timeOf(row[timeAt]);
      if (ts === undefined) continue;
      columns.forEach((column, i) => {
        if (i === timeAt) return;
        const value = numberOf(row[i]);
        if (value !== undefined) add(column, ts, value);
      });
    }
  }

  if (byLine.size === 0) return undefined;
  const kept = [...byLine.entries()].slice(0, MAX_CHART_SERIES);
  const times = [...new Set(kept.flatMap(([, points]) => [...points.keys()]))].sort((a, b) => a - b);
  return {
    times,
    lines: kept.map(([label, points]) => ({ label, values: times.map((ts) => points.get(ts) ?? null) })),
    omitted: byLine.size - kept.length,
  };
}
