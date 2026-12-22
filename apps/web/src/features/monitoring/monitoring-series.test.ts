import { describe, expect, it } from "vitest";
import type { MetricHistory } from "./monitoring-contracts";
import {
  appendLive,
  historyToPoints,
  LIVE_GAP_MS,
  LIVE_WINDOW_MS,
  liveWindow,
  toColumns,
  type MetricPoint,
} from "./monitoring-series";

const point = (ts: number, cpu: number | null = 1): MetricPoint => ({
  ts,
  cpu,
  memoryUsed: 2,
  netRx: 3,
  netTx: 4,
  diskRead: 5,
  diskWrite: 6,
});

describe("historyToPoints", () => {
  it("turns columns into points and keeps gaps as null", () => {
    const history: MetricHistory = {
      range: "1h",
      resolutionSeconds: 60,
      timestamps: [60_000, 120_000],
      series: {
        cpu: [10, null],
        memory_used: [100, 200],
        swap_used: [0, 0],
        load_1: [0.1, 0.2],
        net_rx: [1, 2],
        net_tx: [3, 4],
        disk_read: [5, 6],
        disk_write: [7, 8],
      },
    };
    expect(historyToPoints(history)).toEqual([
      { ts: 60_000, cpu: 10, memoryUsed: 100, netRx: 1, netTx: 3, diskRead: 5, diskWrite: 7 },
      { ts: 120_000, cpu: null, memoryUsed: 200, netRx: 2, netTx: 4, diskRead: 6, diskWrite: 8 },
    ]);
  });
});

describe("liveWindow", () => {
  const now = 10 * LIVE_WINDOW_MS;

  it("fills in from history before the first live point, inside the window", () => {
    const history = [point(now - LIVE_WINDOW_MS - 1), point(now - 120_000), point(now - 60_000), point(now - 1_000)];
    const live = [point(now - 30_000), point(now)];
    expect(liveWindow(history, live, now).map((p) => p.ts)).toEqual([now - 120_000, now - 60_000, now - 30_000, now]);
  });

  it("uses history alone before any live point arrives", () => {
    const history = [point(now - 60_000), point(now)];
    expect(liveWindow(history, [], now)).toHaveLength(2);
  });
});

describe("appendLive", () => {
  it("adds newer points and drops ones that left the window", () => {
    const now = 10 * LIVE_WINDOW_MS;
    const points = [point(now - LIVE_WINDOW_MS - 2_000), point(now - 2_000)];
    expect(appendLive(points, point(now), now).map((p) => p.ts)).toEqual([now - 2_000, now]);
  });

  it("ignores a point it already has, so a polled snapshot doesn't duplicate the socket's", () => {
    const points = [point(1_000), point(3_000)];
    expect(appendLive(points, point(3_000), 3_000)).toBe(points);
  });

  it("marks a hole after a long silence, so the chart doesn't draw a line across it", () => {
    const later = 3_000 + LIVE_GAP_MS + 1;
    const next = appendLive([point(1_000), point(3_000)], point(later), later);
    expect(next.map((p) => [p.ts, p.cpu])).toEqual([
      [1_000, 1],
      [3_000, 1],
      [3_001, null],
      [later, 1],
    ]);
  });

  it("drops a lone stale first snapshot instead of leaving a hole that hides stored history", () => {
    const later = 1_000 + LIVE_GAP_MS + 1;
    expect(appendLive([point(1_000)], point(later), later).map((p) => p.ts)).toEqual([later]);
  });

  it("joins points that arrive at the fallback poll rate", () => {
    expect(appendLive([point(1_000)], point(11_000), 11_000)).toHaveLength(2);
  });
});

describe("toColumns", () => {
  it("puts seconds on x and one column per field", () => {
    expect(toColumns([point(1_000, 5), point(3_000, null)], ["cpu", "netRx"])).toEqual([
      [1, 3],
      [5, null],
      [3, 3],
    ]);
  });
});
