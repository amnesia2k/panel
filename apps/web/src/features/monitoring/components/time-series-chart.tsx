import { useEffect, useMemo, useRef, useState } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { useCssVariable } from "@/features/design-system/use-css-variable";
import { formatClock } from "../monitoring-format";
import { toColumns, type MetricField, type MetricPoint } from "../monitoring-series";

/** The two validated series colours (styles.css); a third would need validating first. */
export type SeriesColor = "--series-1" | "--series-2";

export interface ChartSeries {
  field: MetricField;
  label: string;
  color: SeriesColor;
}

interface TimeSeriesChartProps {
  /** What the chart shows, for screen readers and the table caption. */
  title: string;
  points: readonly MetricPoint[];
  series: readonly ChartSeries[];
  format: (value: number) => string;
  /** Fixed top of the y axis (100 for percentages, total memory). */
  yMax?: number;
  /** Lowest top for the y axis, so an idle server's zeroes don't fill the chart with noise. */
  yFloor?: number;
  /** Show seconds in the readout (the live view moves every 2 s). */
  withSeconds?: boolean;
}

const CHART_HEIGHT = 160;
/** Room on the left for labels like "1023 MiB/s". */
const Y_AXIS_WIDTH = 72;
const LINE_WIDTH = 2;
/**
 * Smooth curves. uPlot's spline is monotone cubic: it never overshoots the
 * readings, so a curve can't dip below 0% or 0 B/s between two points.
 */
const SMOOTH_PATHS = uPlot.paths.spline?.();
const AXIS_FONT = "11px 'Inter Variable', ui-sans-serif, system-ui, sans-serif";

/**
 * A line chart over time, drawn with uPlot (canvas, light enough for a
 * 1 vCPU box's browser tab). The legend under it doubles as the hover
 * readout, and a table view gives the same numbers without the chart.
 */
export function TimeSeriesChart({ title, points, series, format, yMax, yFloor = 1, withSeconds = false }: TimeSeriesChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const plotRef = useRef<uPlot | null>(null);
  const dataRef = useRef<uPlot.AlignedData>([[]]);
  const [cursorIndex, setCursorIndex] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);

  const series1 = useCssVariable("--series-1");
  const series2 = useCssVariable("--series-2");
  const axisInk = useCssVariable("--muted-foreground");
  const gridInk = useCssVariable("--border");

  const data = useMemo(
    () => toColumns(points, series.map((s) => s.field)) as uPlot.AlignedData,
    [points, series],
  );

  // Declared before the build effect so a rebuild (theme change) starts from current data.
  useEffect(() => {
    dataRef.current = data;
    plotRef.current?.setData(data);
  }, [data]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || showTable) return;
    const colorOf = (color: SeriesColor) => (color === "--series-1" ? series1 : series2);
    const axis = (values?: uPlot.Axis["values"]): uPlot.Axis => ({
      stroke: axisInk,
      font: AXIS_FONT,
      grid: { stroke: gridInk, width: 1 },
      ticks: { show: false },
      ...(values ? { values, size: Y_AXIS_WIDTH } : {}),
    });

    const plot = new uPlot(
      {
        width: container.clientWidth,
        height: CHART_HEIGHT,
        legend: { show: false },
        cursor: { drag: { x: false, y: false, setScale: false }, points: { size: 8 } },
        scales: {
          x: { time: true },
          y: { range: (_u, _min, max) => [0, yMax ?? Math.max(max, yFloor)] },
        },
        axes: [axis(), axis((_u, splits) => splits.map((value) => format(value)))],
        series: [
          {},
          ...series.map((s) => ({ label: s.label, stroke: colorOf(s.color), width: LINE_WIDTH, paths: SMOOTH_PATHS, points: { show: false } })),
        ],
        hooks: { setCursor: [(u) => setCursorIndex(u.cursor.idx ?? null)] },
      },
      dataRef.current,
      container,
    );
    plotRef.current = plot;

    const resize = new ResizeObserver(([entry]) => {
      if (entry) plot.setSize({ width: entry.contentRect.width, height: CHART_HEIGHT });
    });
    resize.observe(container);
    return () => {
      resize.disconnect();
      plot.destroy();
      plotRef.current = null;
    };
  }, [series, format, yMax, yFloor, series1, series2, axisInk, gridInk, showTable]);

  const readoutIndex = cursorIndex ?? lastIndex(points);
  const readoutPoint = readoutIndex === null ? undefined : points[readoutIndex];

  return (
    <figure className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <figcaption className="text-sm font-medium">{title}</figcaption>
        <button
          type="button"
          className="rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          aria-pressed={showTable}
          onClick={() => setShowTable((shown) => !shown)}
        >
          {showTable ? "Chart" : "Table"}
        </button>
      </div>

      {showTable ? (
        <ChartTable title={title} points={points} series={series} format={format} withSeconds={withSeconds} />
      ) : (
        <div className="relative">
          <div ref={containerRef} role="img" aria-label={`${title}, line chart. Use the table view for the values.`} />
          {points.length < 2 ? (
            <p className="absolute inset-0 grid place-items-center text-sm text-muted-foreground">Collecting data…</p>
          ) : null}
        </div>
      )}

      <dl className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <dt className="sr-only">Time</dt>
        <dd className="font-mono text-muted-foreground">
          {readoutPoint ? formatClock(readoutPoint.ts, withSeconds) : "–"}
        </dd>
        {series.map((s) => {
          const value = readoutPoint?.[s.field];
          return (
            <div key={s.field} className="flex items-center gap-1.5">
              <dt className="flex items-center gap-1.5 text-muted-foreground">
                <span aria-hidden className="h-0.5 w-3 rounded-full" style={{ background: `var(${s.color})` }} />
                {s.label}
              </dt>
              <dd className="font-mono tabular-nums">{value == null ? "–" : format(value)}</dd>
            </div>
          );
        })}
      </dl>
    </figure>
  );
}

/** The newest point, for the readout while the cursor is off the chart. */
function lastIndex(points: readonly MetricPoint[]): number | null {
  return points.length === 0 ? null : points.length - 1;
}

interface ChartTableProps {
  title: string;
  points: readonly MetricPoint[];
  series: readonly ChartSeries[];
  format: (value: number) => string;
  withSeconds: boolean;
}

/** The chart's numbers, newest first. */
function ChartTable({ title, points, series, format, withSeconds }: ChartTableProps) {
  const rows = [...points].reverse();
  return (
    <div className="overflow-auto rounded-md border border-border" style={{ height: CHART_HEIGHT }}>
      <table className="w-full text-xs">
        <caption className="sr-only">{title}</caption>
        <thead className="sticky top-0 bg-surface text-muted-foreground">
          <tr>
            <th scope="col" className="px-2 py-1 text-left font-medium">
              Time
            </th>
            {series.map((s) => (
              <th key={s.field} scope="col" className="px-2 py-1 text-right font-medium">
                {s.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="font-mono tabular-nums">
          {rows.map((point) => (
            <tr key={point.ts} className="border-t border-border">
              <td className="px-2 py-1">{formatClock(point.ts, withSeconds)}</td>
              {series.map((s) => {
                const value = point[s.field];
                return (
                  <td key={s.field} className="px-2 py-1 text-right">
                    {value == null ? "–" : format(value)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
