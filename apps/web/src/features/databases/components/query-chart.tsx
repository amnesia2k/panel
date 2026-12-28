import { useEffect, useMemo, useRef, useState } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { useCssVariable } from "@/features/design-system/use-css-variable";
import type { ChartData } from "../ts-chart-series";

/** The two validated series colours (styles.css), in line order. */
const SERIES_COLORS = ["--series-1", "--series-2"] as const;
const CHART_HEIGHT = 220;
/** Room on the left for labels like "12.3k". */
const Y_AXIS_WIDTH = 64;
const LINE_WIDTH = 2;
const AXIS_FONT = "11px 'Inter Variable', ui-sans-serif, system-ui, sans-serif";

const NUMBER = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 });
const COMPACT = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });

function timeText(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/**
 * A query result's numbers over time, drawn with uPlot like the Monitoring
 * charts (canvas, light on a small box's browser tab). Straight segments,
 * not curves: these are someone's raw points, and a curve would draw
 * values that were never stored. The legend is the hover readout, and a
 * table view gives the same numbers without the chart.
 */
export function QueryChart({ title, data }: { title: string; data: ChartData }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);
  const series1 = useCssVariable("--series-1");
  const series2 = useCssVariable("--series-2");
  const axisInk = useCssVariable("--muted-foreground");
  const gridInk = useCssVariable("--border");

  // uPlot's time unit is seconds.
  const aligned = useMemo(() => [data.times.map((ms) => ms / 1000), ...data.lines.map((l) => l.values)] as uPlot.AlignedData, [data]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || showTable) return;
    const colors = [series1, series2];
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
        cursor: { drag: { x: false, y: false, setScale: false }, points: { size: 7 } },
        scales: { x: { time: true } },
        axes: [axis(), axis((_u, splits) => splits.map((v) => COMPACT.format(v)))],
        series: [
          {},
          ...data.lines.map((line, i) => ({
            label: line.label,
            stroke: colors[i] ?? series1,
            width: LINE_WIDTH,
            // A gap in one line (the other has a point there) is joined, not dropped.
            spanGaps: true,
            points: { show: data.times.length <= 60 },
          })),
        ],
        hooks: { setCursor: [(u) => setHover(u.cursor.idx ?? null)] },
      },
      aligned,
      container,
    );
    const resize = new ResizeObserver(([entry]) => {
      if (entry) plot.setSize({ width: entry.contentRect.width, height: CHART_HEIGHT });
    });
    resize.observe(container);
    return () => {
      resize.disconnect();
      plot.destroy();
    };
  }, [aligned, data.lines, data.times.length, series1, series2, axisInk, gridInk, showTable]);

  const readout = hover ?? (data.times.length > 0 ? data.times.length - 1 : null);
  const readoutTime = readout === null ? undefined : data.times[readout];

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
        <ChartTable title={title} data={data} />
      ) : (
        <div ref={containerRef} role="img" aria-label={`${title}, line chart. Use the table view for the values.`} />
      )}
      <dl className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <dt className="sr-only">Time</dt>
        <dd className="font-mono text-muted-foreground">{readoutTime === undefined ? "–" : timeText(readoutTime)}</dd>
        {data.lines.map((line, i) => {
          const value = readout === null ? null : line.values[readout];
          return (
            <div key={line.label} className="flex items-center gap-1.5">
              <dt className="flex items-center gap-1.5 text-muted-foreground">
                <span aria-hidden className="h-0.5 w-3 rounded-full" style={{ background: `var(${SERIES_COLORS[i] ?? SERIES_COLORS[0]})` }} />
                {line.label}
              </dt>
              <dd className="font-mono tabular-nums">{value == null ? "–" : NUMBER.format(value)}</dd>
            </div>
          );
        })}
      </dl>
      {data.omitted > 0 ? (
        <p className="text-xs text-muted-foreground">
          {data.omitted} more {data.omitted === 1 ? "line is" : "lines are"} in the table below; filter the query to one or two series to chart them.
        </p>
      ) : null}
    </figure>
  );
}

/** The chart's numbers, newest first. */
function ChartTable({ title, data }: { title: string; data: ChartData }) {
  const order = data.times.map((_, i) => i).reverse();
  return (
    <div className="overflow-auto rounded-md border border-border" style={{ height: CHART_HEIGHT }}>
      <table className="w-full text-xs">
        <caption className="sr-only">{title}</caption>
        <thead className="sticky top-0 bg-surface text-muted-foreground">
          <tr>
            <th scope="col" className="px-2 py-1 text-left font-medium">
              Time
            </th>
            {data.lines.map((line) => (
              <th key={line.label} scope="col" className="px-2 py-1 text-right font-medium">
                {line.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="font-mono tabular-nums">
          {order.map((i) => (
            <tr key={data.times[i]} className="border-t border-border">
              <td className="px-2 py-1">{timeText(data.times[i] ?? 0)}</td>
              {data.lines.map((line) => {
                const value = line.values[i];
                return (
                  <td key={line.label} className="px-2 py-1 text-right">
                    {value == null ? "–" : NUMBER.format(value)}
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
