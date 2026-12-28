import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Eraser, LineChart, PenLine } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { InlineError } from "@/components/ui/inline-error";
import { Panel } from "@/components/ui/panel";
import { SelectField } from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { TextField } from "@/components/ui/text-field";
import { useSession } from "@/features/auth/auth-hooks";
import { cn } from "@/lib/cn";
import type { Connection } from "../databases-contracts";
import { databasesKeys } from "../databases-keys";
import { rowsChangedText } from "../databases-format";
import { applyTsChange, previewTsChange } from "../models-api";
import { TS_PRECISIONS, type TsChangeRequest, type TsPrecision, type TsTree } from "../models-contracts";
import { useTsBuckets, useTsLatest, useTsMeasurement, useTsMeasurements } from "../models-hooks";
import { chartSeries } from "../ts-chart-series";
import { ChangeDialog } from "./change-dialogs";
import type { DatabaseSearch } from "./database-page";
import { QueryChart } from "./query-chart";
import { ResultsGrid } from "./results-grid";

const HOUR = 3600;
const DAY = 24 * HOUR;
/** How far back the latest points are looked for. */
const RANGES = [
  { seconds: HOUR, label: "Last hour" },
  { seconds: DAY, label: "Last 24 hours" },
  { seconds: 7 * DAY, label: "Last 7 days" },
  { seconds: 30 * DAY, label: "Last 30 days" },
] as const;

function retentionText(seconds: number | null): string {
  if (seconds === null) return "kept forever";
  if (seconds % DAY === 0) return `kept ${seconds / DAY} ${seconds === DAY ? "day" : "days"}`;
  return `kept ${Math.round(seconds / HOUR)} h`;
}

/** Browse for time-series databases: buckets and their measurements on the left, the newest points on the right. */
export function TimeSeriesBrowse({ connection, search }: { connection: Connection; search: DatabaseSearch }) {
  const tree = useTsBuckets(connection.id);
  const bucket = search.database;
  const measurements = useTsMeasurements(connection.id, bucket);

  return (
    <div className="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
      <Panel className="flex max-h-[75vh] flex-col overflow-hidden">
        {tree.isPending ? <div className="p-4"><LoadingState label="Reading buckets…" /></div> : null}
        {tree.isError ? <div className="p-4"><ErrorState message={tree.error.message} /></div> : null}
        {tree.data ? (
          <nav aria-label="Buckets" className="flex-1 overflow-auto p-2 text-sm">
            <p className="px-2 pb-1 text-xs text-muted-foreground">Organisation {tree.data.org}</p>
            {tree.data.buckets.length === 0 ? <p className="p-2 text-muted-foreground">No buckets this login can read.</p> : null}
            <ul>
              {tree.data.buckets.map((b) => {
                const open = bucket === b.name;
                return (
                  <li key={b.name}>
                    <Link
                      to="/databases/$id"
                      params={{ id: connection.id }}
                      search={{ tab: "browse", database: b.name, view: "rows" }}
                      aria-current={open && !search.collection ? "page" : undefined}
                      className={cn("flex items-center gap-2 rounded px-2 py-1 hover:bg-muted", open && "font-medium")}
                    >
                      <span className="min-w-0 flex-1 truncate">{b.name}</span>
                      <span className="text-xs text-muted-foreground">{b.system ? "system" : retentionText(b.retentionSeconds)}</span>
                    </Link>
                    {open ? (
                      <ul className="ml-3 border-l border-border pl-2">
                        {measurements.isPending ? <li className="px-2 py-1 text-xs text-muted-foreground">Reading measurements…</li> : null}
                        {measurements.isError ? <li className="px-2 py-1 text-xs text-danger">{measurements.error.message}</li> : null}
                        {measurements.data?.length === 0 ? <li className="px-2 py-1 text-xs text-muted-foreground">No points in the last 30 days.</li> : null}
                        {measurements.data?.map((m) => (
                          <li key={m}>
                            <Link
                              to="/databases/$id"
                              params={{ id: connection.id }}
                              search={{ tab: "browse", database: b.name, collection: m, view: "rows" }}
                              aria-current={search.collection === m ? "page" : undefined}
                              className={cn("flex items-center gap-2 rounded px-2 py-1 font-mono text-xs hover:bg-muted", search.collection === m && "bg-muted font-medium")}
                            >
                              <LineChart aria-hidden className="h-3 w-3 shrink-0 text-muted-foreground" />
                              <span className="min-w-0 truncate">{m}</span>
                            </Link>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </nav>
        ) : null}
      </Panel>
      {bucket ? (
        <BucketView key={bucket} connection={connection} tree={tree.data} bucket={bucket} measurement={search.collection} />
      ) : (
        <p className="rounded-lg border border-dashed border-border px-5 py-8 text-center text-sm text-muted-foreground">Pick a bucket, then a measurement, to see its newest points.</p>
      )}
    </div>
  );
}

function BucketView({ connection, tree, bucket, measurement }: { connection: Connection; tree?: TsTree; bucket: string; measurement?: string }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const system = tree?.buckets.find((b) => b.name === bucket)?.system === true;
  const canChange = session.data?.role === "admin" && !connection.readOnly && !system;
  const [dialog, setDialog] = useState<"write" | "delete">();
  const [change, setChange] = useState<{ request: TsChangeRequest; title: string; danger: boolean; actionLabel: string }>();
  const [notice, setNotice] = useState<string>();

  return (
    <Panel className="flex min-w-0 flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-mono text-sm font-semibold">
          {bucket}
          {measurement ? <span className="text-muted-foreground"> › {measurement}</span> : null}
        </h2>
        {canChange ? (
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => setDialog("write")}>
              <PenLine aria-hidden className="h-3.5 w-3.5" />
              Write points
            </Button>
            <Button size="sm" variant="outline" onClick={() => setDialog("delete")}>
              <Eraser aria-hidden className="h-3.5 w-3.5" />
              Delete a time range
            </Button>
          </div>
        ) : null}
      </div>
      {notice ? (
        <p role="status" className="rounded-md bg-signal-soft px-3 py-2 text-sm">
          {notice}
        </p>
      ) : null}
      {measurement ? (
        <MeasurementView key={measurement} connection={connection} bucket={bucket} measurement={measurement} />
      ) : (
        <p className="text-sm text-muted-foreground">Pick a measurement on the left to see its fields, tags and newest points.</p>
      )}
      {dialog === "write" ? (
        <WritePointsDialog
          bucket={bucket}
          onCancel={() => setDialog(undefined)}
          onNext={(lineProtocol, precision) => {
            setDialog(undefined);
            setChange({ request: { bucket, kind: "points.write", lineProtocol, precision }, title: `Write points to ${bucket}`, danger: false, actionLabel: "Write" });
          }}
        />
      ) : null}
      {dialog === "delete" ? (
        <DeleteRangeDialog
          bucket={bucket}
          measurement={measurement}
          onCancel={() => setDialog(undefined)}
          onNext={(start, stop, predicate) => {
            setDialog(undefined);
            setChange({ request: { bucket, kind: "points.delete", start, stop, predicate }, title: `Delete points from ${bucket}`, danger: true, actionLabel: "Delete" });
          }}
        />
      ) : null}
      {change ? (
        <ChangeDialog
          previewKey={[connection.id, change.request]}
          loadPreview={() => previewTsChange(connection.id, change.request, connection.statementTimeoutMs)}
          apply={(confirm) => applyTsChange(connection.id, { ...change.request, ...(confirm !== undefined ? { confirm } : {}) }, connection.statementTimeoutMs)}
          title={change.title}
          actionLabel={change.actionLabel}
          danger={change.danger}
          onCancel={() => setChange(undefined)}
          onDone={(count) => {
            const wrote = change.request.kind === "points.write";
            setChange(undefined);
            // A delete doesn't say how many points went, so it reports done rather than a count.
            setNotice(wrote ? `${count} ${count === 1 ? "point" : "points"} written` : count > 0 ? rowsChangedText(count) : "The time range was deleted");
            void queryClient.invalidateQueries({ queryKey: [...databasesKeys.connection(connection.id), "ts-latest"] });
            void queryClient.invalidateQueries({ queryKey: databasesKeys.tsMeasurements(connection.id, bucket) });
          }}
        />
      ) : null}
    </Panel>
  );
}

function MeasurementView({ connection, bucket, measurement }: { connection: Connection; bucket: string; measurement: string }) {
  const info = useTsMeasurement(connection.id, bucket, measurement);
  const [rangeSeconds, setRangeSeconds] = useState<number>(DAY);
  const latest = useTsLatest(connection.id, { bucket, measurement, rangeSeconds }, connection.statementTimeoutMs);
  const chart = useMemo(() => (latest.data ? chartSeries(latest.data.columns, latest.data.rows) : undefined), [latest.data]);

  return (
    <div className="flex flex-col gap-3">
      {info.data ? (
        <dl className="grid gap-1 text-xs sm:grid-cols-[auto_1fr] sm:gap-x-3">
          <dt className="text-muted-foreground">Fields</dt>
          <dd className="font-mono">{info.data.fields.join(", ") || "none"}</dd>
          <dt className="text-muted-foreground">Tags</dt>
          <dd className="font-mono">{info.data.tags.join(", ") || "none"}</dd>
        </dl>
      ) : null}
      {info.isError ? <InlineError>{info.error.message}</InlineError> : null}
      <div className="w-48">
        <SelectField
          label="Look back"
          value={String(rangeSeconds)}
          onChange={(v) => setRangeSeconds(Number(v))}
          options={RANGES.map((r) => ({ value: String(r.seconds), label: r.label }))}
        />
      </div>
      {latest.isPending ? <LoadingState label="Reading the newest points…" /> : null}
      {latest.isError ? <InlineError>{latest.error.message}</InlineError> : null}
      {latest.data && latest.data.rows.length === 0 ? <p className="text-sm text-muted-foreground">No points in this range.</p> : null}
      {chart ? <QueryChart title={`${measurement}, newest points`} data={chart} /> : null}
      {latest.data && latest.data.rows.length > 0 ? (
        <>
          <p className="text-xs text-muted-foreground">The newest {latest.data.rows.length} points across every series, newest first.</p>
          <ResultsGrid columns={latest.data.columns} rows={latest.data.rows} truncated={latest.data.truncated} />
        </>
      ) : null}
    </div>
  );
}

/** Lines of InfluxDB's line protocol: measurement,tag=value field=value timestamp. */
function WritePointsDialog({ bucket, onNext, onCancel }: { bucket: string; onNext: (lines: string, precision: TsPrecision) => void; onCancel: () => void }) {
  const [lines, setLines] = useState("");
  const [precision, setPrecision] = useState<TsPrecision>("s");
  const empty = lines.trim() === "";
  return (
    <Dialog
      open
      size="lg"
      onClose={onCancel}
      title={`Write points to ${bucket}`}
      description="One point per line. Leave out the timestamp and InfluxDB uses the time it receives the point. A point with the same measurement, tags and time as one already stored replaces its fields."
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button disabled={empty} onClick={() => onNext(lines, precision)}>
            Review the write
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Line protocol</span>
          <textarea
            value={lines}
            onChange={(e) => setLines(e.target.value)}
            rows={8}
            spellCheck={false}
            placeholder={"cpu,host=web1 usage=12.5\ncpu,host=web2 usage=3.1 1767225600"}
            className="rounded-md border border-input bg-surface px-3 py-2 font-mono text-xs"
          />
        </label>
        <div className="w-56">
          <SelectField
            label="Timestamp unit"
            value={precision}
            onChange={(v) => setPrecision(v as TsPrecision)}
            options={TS_PRECISIONS.map((p) => ({ value: p, label: PRECISION_LABEL[p] }))}
          />
        </div>
      </div>
    </Dialog>
  );
}

const PRECISION_LABEL: Record<TsPrecision, string> = { s: "Seconds", ms: "Milliseconds", us: "Microseconds", ns: "Nanoseconds" };

/** "2026-01-31T10:00" (a datetime-local value) as RFC 3339 in UTC, or undefined. */
function toRfc3339(local: string): string | undefined {
  const ms = Date.parse(local);
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function DeleteRangeDialog({
  bucket,
  measurement,
  onNext,
  onCancel,
}: {
  bucket: string;
  measurement?: string;
  onNext: (start: string, stop: string, predicate: string) => void;
  onCancel: () => void;
}) {
  const [start, setStart] = useState("");
  const [stop, setStop] = useState("");
  const [predicate, setPredicate] = useState(measurement ? `_measurement="${measurement}"` : "");
  const from = toRfc3339(start);
  const to = toRfc3339(stop);
  const problem = start && stop && from && to && from >= to ? "The start must be before the end." : undefined;
  return (
    <Dialog
      open
      onClose={onCancel}
      title={`Delete points from ${bucket}`}
      description="Every point between the two times that matches the filter is deleted. There is no undo, and InfluxDB doesn't say how many points went."
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="danger" disabled={!from || !to || Boolean(problem)} onClick={() => from && to && onNext(from, to, predicate.trim())}>
            Review the delete
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label="From" type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
          <TextField label="To" type="datetime-local" value={stop} onChange={(e) => setStop(e.target.value)} />
        </div>
        <TextField
          label="Filter (optional)"
          value={predicate}
          onChange={(e) => setPredicate(e.target.value)}
          className="font-mono"
          spellCheck={false}
          hint={'For example _measurement="cpu" AND host="web1". Empty deletes every measurement in the range.'}
        />
        {problem ? <InlineError>{problem}</InlineError> : null}
      </div>
    </Dialog>
  );
}
