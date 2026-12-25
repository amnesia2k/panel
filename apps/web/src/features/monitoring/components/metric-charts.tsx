import { useMemo, useState } from "react";
import { Panel, PanelBody } from "@/components/ui/panel";
import { ErrorState } from "@/components/ui/state-panels";
import { cn } from "@/lib/cn";
import { HISTORY_RANGES, type HistoryRange } from "../monitoring-contracts";
import { formatBytes, formatPercent, formatRate } from "../monitoring-format";
import { useMetricHistory, type LiveMetrics } from "../monitoring-hooks";
import { historyToPoints, LIVE_WINDOW_MS, liveWindow } from "../monitoring-series";
import { LiveStatusBadge } from "./live-status-badge";
import { TimeSeriesChart, type ChartSeries } from "./time-series-chart";

type ChartRange = "live" | HistoryRange;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** How much time each range button shows on the x axis. */
const RANGE_SPAN_MS: Record<ChartRange, number> = {
  live: LIVE_WINDOW_MS,
  "1h": HOUR_MS,
  "6h": 6 * HOUR_MS,
  "24h": DAY_MS,
  "7d": 7 * DAY_MS,
  "30d": 30 * DAY_MS,
};

const RANGE_LABELS: Record<ChartRange, string> = { live: "Live", "1h": "1 h", "6h": "6 h", "24h": "24 h", "7d": "7 d", "30d": "30 d" };
/** Past a day the readout needs the date as well as the time. */
const DATED_RANGES: ReadonlySet<ChartRange> = new Set(["7d", "30d"]);
const CHART_RANGES: readonly ChartRange[] = ["live", ...HISTORY_RANGES];

// Module-level so the charts aren't rebuilt on every render.
const CPU_SERIES: readonly ChartSeries[] = [{ field: "cpu", label: "CPU", color: "--series-1" }];
const MEMORY_SERIES: readonly ChartSeries[] = [{ field: "memoryUsed", label: "Used", color: "--series-1" }];
const NETWORK_SERIES: readonly ChartSeries[] = [
  { field: "netRx", label: "Received", color: "--series-1" },
  { field: "netTx", label: "Sent", color: "--series-2" },
];
const DISK_SERIES: readonly ChartSeries[] = [
  { field: "diskRead", label: "Read", color: "--series-1" },
  { field: "diskWrite", label: "Written", color: "--series-2" },
];
/** An idle link still shows a scale of a few KiB/s instead of a flat line at the top. */
const RATE_FLOOR_BYTES = 4 * 1024;
const PERCENT_MAX = 100;

interface MetricChartsProps {
  live: LiveMetrics;
}

/** CPU, memory, network and disk over time: live (last 15 min) or stored history. */
export function MetricCharts({ live }: MetricChartsProps) {
  const [range, setRange] = useState<ChartRange>("live");
  // Live view starts from the stored hour so it isn't empty on page load.
  const history = useMetricHistory(range === "live" ? "1h" : range);

  const points = useMemo(() => {
    const stored = history.data ? historyToPoints(history.data) : [];
    if (range !== "live") return stored;
    // The window ends at the newest reading (server time), not the browser clock.
    return liveWindow(stored, live.points, live.latest?.at ?? stored.at(-1)?.ts ?? 0);
  }, [history.data, live.points, live.latest?.at, range]);

  const isLive = range === "live";
  const withDate = DATED_RANGES.has(range);
  // Ends at the newest reading (server time), so the newest point sits at the right edge.
  const windowEnd = live.latest?.at ?? points.at(-1)?.ts;
  const timeWindow = windowEnd === undefined ? undefined : { from: windowEnd - RANGE_SPAN_MS[range], to: windowEnd };
  const memoryTotal = live.latest?.memory.totalBytes;

  return (
    <Panel aria-label="Metrics over time">
      <header className="flex flex-wrap items-center justify-between gap-3 px-5 pt-4">
        <div className="flex items-center gap-3">
          <h2 className="font-sans text-sm font-medium tracking-normal text-muted-foreground">Over time</h2>
          {isLive ? <LiveStatusBadge status={live.status} /> : null}
        </div>
        <div role="group" aria-label="Time range" className="flex rounded-md border border-border p-0.5">
          {CHART_RANGES.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={range === option}
              onClick={() => setRange(option)}
              className={cn(
                "rounded px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground",
                range === option && "bg-muted text-foreground",
              )}
            >
              {RANGE_LABELS[option]}
            </button>
          ))}
        </div>
      </header>
      <PanelBody className="pt-4">
        {history.isError && !isLive ? <ErrorState message={history.error.message} /> : null}
        <div className="grid gap-x-8 gap-y-6 lg:grid-cols-2">
          <TimeSeriesChart title="CPU" points={points} series={CPU_SERIES} format={formatPercent} yMax={PERCENT_MAX} withSeconds={isLive} withDate={withDate} timeWindow={timeWindow} />
          <TimeSeriesChart title="Memory used" points={points} series={MEMORY_SERIES} format={formatBytes} yMax={memoryTotal} withSeconds={isLive} withDate={withDate} timeWindow={timeWindow} />
          <TimeSeriesChart title="Network" points={points} series={NETWORK_SERIES} format={formatRate} yFloor={RATE_FLOOR_BYTES} withSeconds={isLive} withDate={withDate} timeWindow={timeWindow} />
          <TimeSeriesChart title="Disk I/O" points={points} series={DISK_SERIES} format={formatRate} yFloor={RATE_FLOOR_BYTES} withSeconds={isLive} withDate={withDate} timeWindow={timeWindow} />
        </div>
      </PanelBody>
    </Panel>
  );
}
