import { useQueryClient } from "@tanstack/react-query";
import { Play, Square } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { Select } from "@/components/ui/select";
import { useSession } from "@/features/auth/auth-hooks";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { useWithPassword } from "@/features/auth/use-with-password";
import type { Connection } from "../databases-contracts";
import { confirmFromError, newQueryId } from "../databases-format";
import { databasesKeys } from "../databases-keys";
import { cancelTsQuery, runTsQuery } from "../models-api";
import { TS_LANGUAGES, type TsLanguage, type TsQueryRun } from "../models-contracts";
import { useTsBuckets } from "../models-hooks";
import { chartSeries } from "../ts-chart-series";
import { TypeToConfirmDialog } from "./change-dialogs";
import { QueryChart } from "./query-chart";
import { ResultsGrid } from "./results-grid";
import { SqlEditor } from "./sql-editor";

const LANGUAGE_LABEL: Record<TsLanguage, string> = { flux: "Flux", influxql: "InfluxQL" };

/** Where each language starts: the last hour of one bucket, averaged per minute. */
function template(language: TsLanguage, bucket: string): string {
  if (language === "influxql") return "SHOW MEASUREMENTS";
  return [
    `from(bucket: "${bucket || "my-bucket"}")`,
    "  |> range(start: -1h)",
    '  |> filter(fn: (r) => r._measurement == "cpu")',
    "  |> aggregateWindow(every: 1m, fn: mean, createEmpty: false)",
  ].join("\n");
}

/**
 * Query for time-series databases: Flux or InfluxQL, with the result as a
 * chart when it has a time column and numbers, and always as a table.
 */
export function TimeSeriesQuery({ connection, bucket: initialBucket }: { connection: Connection; bucket?: string }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const tree = useTsBuckets(connection.id);
  const languages = TS_LANGUAGES.filter((l) => connection.capabilities.languages?.includes(l) ?? l === "flux");
  const [language, setLanguage] = useState<TsLanguage>(languages[0] ?? "flux");
  const [picked, setPicked] = useState(initialBucket ?? "");
  const bucket = picked || tree.data?.buckets.find((b) => !b.system)?.name || "";
  const [text, setText] = useState<string>();
  const statement = text ?? template(language, bucket);
  const [result, setResult] = useState<TsQueryRun>();
  const [error, setError] = useState<string>();
  const [running, setRunning] = useState<string>();
  const [allowWrites, setAllowWrites] = useState(false);
  const [confirm, setConfirm] = useState<{ reason: string; confirmName: string; statement: string }>();
  const password = useWithPassword(setError);
  const canWrite = !connection.readOnly && session.data?.role === "admin";
  const chart = useMemo(() => (result ? chartSeries(result.columns, result.rows) : undefined), [result]);

  const pickLanguage = (next: string) => {
    const lang = next as TsLanguage;
    // Swap the example only while the text is still an untouched example.
    if (text === undefined || text === template(language, bucket) || text.trim() === "") setText(undefined);
    setLanguage(lang);
  };

  const run = (typed?: string) => {
    if (running || statement.trim() === "") return;
    setError(undefined);
    const sent = statement;
    void password.run(async () => {
      const queryId = newQueryId();
      setRunning(queryId);
      try {
        setResult(
          await runTsQuery(
            connection.id,
            {
              language,
              statement: sent,
              ...(language === "influxql" && bucket ? { bucket } : {}),
              queryId,
              ...(canWrite && allowWrites ? { allowWrites: true } : {}),
              ...(typed !== undefined ? { confirm: typed } : {}),
            },
            connection.statementTimeoutMs,
          ),
        );
      } catch (e: unknown) {
        const needed = confirmFromError(e);
        if (!needed) throw e;
        setConfirm({ ...needed, statement: sent });
      } finally {
        setRunning(undefined);
        void queryClient.invalidateQueries({ queryKey: databasesKeys.history(connection.id) });
      }
    });
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {languages.length > 1 ? (
          <div className="w-36">
            <Select size="sm" aria-label="Language" value={language} onChange={pickLanguage} options={languages.map((l) => ({ value: l, label: LANGUAGE_LABEL[l] }))} />
          </div>
        ) : null}
        <div className="w-56">
          <Select
            size="sm"
            mono
            aria-label="Bucket"
            value={bucket}
            onChange={setPicked}
            placeholder={tree.isPending ? "Reading buckets…" : "No buckets"}
            options={(tree.data?.buckets ?? []).map((b) => ({ value: b.name, label: b.name }))}
          />
        </div>
        <span className="text-xs text-muted-foreground">
          {language === "flux" ? "Flux names its bucket in from(); the list fills the example." : "InfluxQL reads the bucket picked here."}
        </span>
      </div>
      <SqlEditor
        value={statement}
        onChange={setText}
        onRun={() => run()}
        names={[]}
        language={language === "influxql" ? "sql" : "plaintext"}
        label={`${LANGUAGE_LABEL[language]} query`}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => run()} isPending={running !== undefined} pendingLabel="Running…" disabled={statement.trim() === ""}>
          <Play aria-hidden className="h-3.5 w-3.5" />
          Run <kbd className="ml-1 text-xs opacity-70">Ctrl+Enter</kbd>
        </Button>
        {running ? (
          <Button size="sm" variant="outline" onClick={() => void cancelTsQuery(connection.id, running).catch(() => undefined)}>
            <Square aria-hidden className="h-3.5 w-3.5" />
            Cancel
          </Button>
        ) : null}
        <span className="text-xs text-muted-foreground">Stops after {Math.round(connection.statementTimeoutMs / 1000)} s; up to 5,000 rows come back.</span>
        {canWrite ? (
          <label className="ml-auto flex items-center gap-2 text-sm">
            <input type="checkbox" checked={allowWrites} onChange={(e) => setAllowWrites(e.target.checked)} />
            Allow writes (to(), INTO, DROP)
          </label>
        ) : (
          <span className="ml-auto text-xs text-muted-foreground">Read-only: queries that write are refused.</span>
        )}
      </div>
      {canWrite && allowWrites ? (
        <p className="rounded-md bg-amber-soft px-3 py-2 text-sm text-amber-strong">
          Changes are on: to() and SELECT INTO really write points, and DROP or DELETE removes data, after your password. There is no undo.
        </p>
      ) : null}
      {error ? <InlineError>{error}</InlineError> : null}
      {result ? (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">
            {result.rows.length}
            {result.hasMore ? "+" : ""} {result.rows.length === 1 ? "row" : "rows"} in {result.durationMs} ms
            {result.hasMore ? " (only the first ones are shown: narrow the range or aggregate)" : ""}
            {result.wrote ? " · writes were allowed" : ""}
          </p>
          {chart ? <QueryChart title="Query result" data={chart} /> : null}
          <ResultsGrid columns={result.columns} rows={result.rows} truncated={result.truncated} />
        </div>
      ) : null}
      <ReauthDialog open={password.asking} action="change data in this database" onCancel={password.cancel} onConfirmed={() => void password.retry()} />
      {confirm ? (
        <TypeToConfirmDialog
          reason={confirm.reason}
          confirmName={confirm.confirmName}
          onCancel={() => setConfirm(undefined)}
          onConfirm={(name) => {
            setConfirm(undefined);
            // Only the statement the warning was about: an edited one is checked again.
            if (confirm.statement === statement) run(name);
          }}
        />
      ) : null}
    </div>
  );
}
