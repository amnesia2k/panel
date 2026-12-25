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
  /** Show the date in readouts too (the 7- and 30-day ranges). */
  withDate?: boolean;
  /**
   * The time span the x axis covers (ms since epoch), whatever the data. A
   * 24 h chart on a panel installed 10 minutes ago then shows 10 minutes of
   * line at the right edge, not 10 minutes stretched to look like a day.
   */
  timeWindow?: { from: number; to: number };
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
/** Gap between the cursor and the tooltip. */
const TOOLTIP_OFFSET_PX = 12;
/** Past this share of the width, the tooltip flips to the cursor's left so it stays on screen. */
const TOOLTIP_FLIP_AT = 0.6;
/**
 * The nearest reading must be this close to the pointer (px) to show. Over a
 * stretch with no data (before the panel was installed, a gap) the tooltip
 * stays hidden instead of showing a reading from somewhere else.
 */
const TOOLTIP_SNAP_PX = 24;

/** Where the pointer is on the chart: the nearest point, and the cursor in px within the chart box. */
interface Hover {
  index: number;
  left: number;
  top: number;
  width: number;
}

/**
 * A line chart over time, drawn with uPlot (canvas, light enough for a
 * 1 vCPU box's browser tab). The legend under it doubles as the hover
 * readout, and a table view gives the same numbers without the chart.
 */
export function TimeSeriesChart({
  title,
  points,
  series,
  format,
  yMax,
  yFloor = 1,
  withSeconds = false,
  withDate = false,
  timeWindow,
}: TimeSeriesChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const plotRef = useRef<uPlot | null>(null);
  const dataRef = useRef<uPlot.AlignedData>([[]]);
  // Read by the x scale on every redraw, so a moving window doesn't rebuild the chart.
  const windowRef = useRef<[number, number] | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  const [showTable, setShowTable] = useState(false);

  const series1 = useCssVariable("--series-1");
  const series2 = useCssVariable("--series-2");
  const axisInk = useCssVariable("--muted-foreground");
  const gridInk = useCssVariable("--border");

  const data = useMemo(
    () => toColumns(points, series.map((s) => s.field)) as uPlot.AlignedData,
    [points, series],
  );

  const windowFrom = timeWindow?.from;
  const windowTo = timeWindow?.to;

  // Declared before the build effect so a rebuild (theme change) starts from current data.
  useEffect(() => {
    // uPlot's time unit is seconds.
    windowRef.current = windowFrom !== undefined && windowTo !== undefined ? [windowFrom / 1000, windowTo / 1000] : null;
    dataRef.current = data;
    plotRef.current?.setData(data);
  }, [data, windowFrom, windowTo]);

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
          x: { time: true, range: (_u, min, max) => windowRef.current ?? [min, max] },
          y: { range: (_u, _min, max) => [0, yMax ?? Math.max(max, yFloor)] },
        },
        axes: [axis(), axis((_u, splits) => splits.map((value) => format(value)))],
        series: [
          {},
          ...series.map((s) => ({ label: s.label, stroke: colorOf(s.color), width: LINE_WIDTH, paths: SMOOTH_PATHS, points: { show: false } })),
        ],
        hooks: { setCursor: [(u) => setHover(hoverOf(u, container))] },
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

  const readoutIndex = hover?.index ?? lastIndex(points);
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
        <ChartTable title={title} points={points} series={series} format={format} withSeconds={withSeconds} withDate={withDate} />
      ) : (
        <div className="relative">
          <div ref={containerRef} role="img" aria-label={`${title}, line chart. Use the table view for the values.`} />
          {points.length < 2 ? (
            <p className="absolute inset-0 grid place-items-center text-sm text-muted-foreground">Collecting data…</p>
          ) : null}
          {hover && readoutPoint ? (
            // Hidden from screen readers: the readout under the chart says the same.
            <div
              aria-hidden
              className="pointer-events-none absolute z-10 flex flex-col gap-1 whitespace-nowrap rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs shadow-md"
              style={{
                left: hover.left,
                top: hover.top,
                transform:
                  hover.left > hover.width * TOOLTIP_FLIP_AT
                    ? `translate(calc(-100% - ${TOOLTIP_OFFSET_PX}px), -50%)`
                    : `translate(${TOOLTIP_OFFSET_PX}px, -50%)`,
              }}
            >
              <span className="font-mono text-muted-foreground">{formatClock(readoutPoint.ts, withSeconds, withDate)}</span>
              {series.map((s) => {
                const value = readoutPoint[s.field];
                return (
                  <span key={s.field} className="flex items-center gap-1.5">
                    <span className="h-0.5 w-3 rounded-full" style={{ background: `var(${s.color})` }} />
                    <span className="text-muted-foreground">{s.label}</span>
                    <span className="ml-auto pl-3 font-mono tabular-nums">{value == null ? "–" : format(value)}</span>
                  </span>
                );
              })}
            </div>
          ) : null}
        </div>
      )}

      <dl className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <dt className="sr-only">Time</dt>
        <dd className="font-mono text-muted-foreground">
          {readoutPoint ? formatClock(readoutPoint.ts, withSeconds, withDate) : "–"}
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

/** The reading under the pointer, in px within the chart's box; null when there is none nearby. */
function hoverOf(u: uPlot, container: HTMLElement): Hover | null {
  const { idx, left, top } = u.cursor;
  const ts = idx == null ? undefined : u.data[0][idx];
  if (idx == null || ts === undefined || left == null || top == null || left < 0) return null;
  // Anchor to the reading itself, not the pointer, so the tooltip and the line agree.
  const pointLeft = u.valToPos(ts, "x");
  if (Math.abs(pointLeft - left) > TOOLTIP_SNAP_PX) return null;
  // The plot area sits inside the axes, so offset by where it starts.
  const plotBox = u.over.getBoundingClientRect();
  const box = container.getBoundingClientRect();
  return { index: idx, left: plotBox.left - box.left + pointLeft, top: plotBox.top - box.top + top, width: box.width };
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
  withDate: boolean;
}

/** The chart's numbers, newest first. */
function ChartTable({ title, points, series, format, withSeconds, withDate }: ChartTableProps) {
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
              <td className="px-2 py-1">{formatClock(point.ts, withSeconds, withDate)}</td>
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
