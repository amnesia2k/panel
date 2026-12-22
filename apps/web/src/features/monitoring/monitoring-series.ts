import type { MetricHistory, MetricSnapshot } from "./monitoring-contracts";

/** One moment on the charts, whatever its source (history or live). */
export interface MetricPoint {
  /** ms since epoch */
  ts: number;
  cpu: number | null;
  memoryUsed: number | null;
  netRx: number | null;
  netTx: number | null;
  diskRead: number | null;
  diskWrite: number | null;
}

export type MetricField = Exclude<keyof MetricPoint, "ts">;

/** How far back the live view reaches. */
export const LIVE_WINDOW_MS = 15 * 60_000;

/** The stored minutes, as points. */
export function historyToPoints(history: MetricHistory): MetricPoint[] {
  const { series } = history;
  return history.timestamps.map((ts, i) => ({
    ts,
    cpu: series.cpu[i] ?? null,
    memoryUsed: series.memory_used[i] ?? null,
    netRx: series.net_rx[i] ?? null,
    netTx: series.net_tx[i] ?? null,
    diskRead: series.disk_read[i] ?? null,
    diskWrite: series.disk_write[i] ?? null,
  }));
}

/** A live snapshot, as a point. */
export function snapshotToPoint(snapshot: MetricSnapshot): MetricPoint {
  return {
    ts: snapshot.at,
    cpu: snapshot.cpu.percent,
    memoryUsed: snapshot.memory.usedBytes,
    netRx: snapshot.network.rxBytesPerSecond,
    netTx: snapshot.network.txBytesPerSecond,
    diskRead: snapshot.diskIo.readBytesPerSecond,
    diskWrite: snapshot.diskIo.writeBytesPerSecond,
  };
}

/**
 * The live window: stored minutes first, so the chart isn't empty when the
 * page opens, then the 2-second points that arrived since. Points older
 * than the window are dropped.
 */
export function liveWindow(
  history: readonly MetricPoint[],
  live: readonly MetricPoint[],
  now: number,
): MetricPoint[] {
  const since = now - LIVE_WINDOW_MS;
  const firstLive = live[0]?.ts ?? Infinity;
  const older = history.filter((p) => p.ts >= since && p.ts < firstLive);
  return [...older, ...live.filter((p) => p.ts >= since)];
}

/**
 * Live points further apart than this have a hole between them (a dropped
 * socket, a stale first snapshot). Above the 10 s fallback poll, so polling
 * still draws a joined line.
 */
export const LIVE_GAP_MS = 15_000;

/** A point with no values: uPlot breaks the line there instead of drawing across the hole. */
function gapAfter(ts: number): MetricPoint {
  return { ts: ts + 1, cpu: null, memoryUsed: null, netRx: null, netTx: null, diskRead: null, diskWrite: null };
}

/** Keeps a rolling buffer of live points, oldest dropped, no duplicates, holes marked. */
export function appendLive(points: readonly MetricPoint[], next: MetricPoint, now: number): MetricPoint[] {
  const last = points.at(-1);
  if (last && next.ts <= last.ts) return points as MetricPoint[];
  const since = now - LIVE_WINDOW_MS;
  if (last && next.ts - last.ts > LIVE_GAP_MS) {
    // A lone old point is the snapshot the server already had when the page
    // connected (up to a minute old while nobody watches). Drop it: stored
    // history fills that stretch, and a gap marker would only hide it.
    if (points.length === 1) return [next];
    return [...points.filter((p) => p.ts >= since), gapAfter(last.ts), next];
  }
  return [...points.filter((p) => p.ts >= since), next];
}

/** uPlot's columns: seconds on x (uPlot's time unit), one array per series. */
export function toColumns(points: readonly MetricPoint[], fields: readonly MetricField[]): [number[], ...(number | null)[][]] {
  return [points.map((p) => p.ts / 1000), ...fields.map((field) => points.map((p) => p[field]))];
}
