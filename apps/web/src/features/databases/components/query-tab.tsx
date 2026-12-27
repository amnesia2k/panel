import { useQueryClient } from "@tanstack/react-query";
import { Download, Play, Save, Square, Trash2, Workflow } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { LoadingState } from "@/components/ui/state-panels";
import { useSession } from "@/features/auth/auth-hooks";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { useWithPassword } from "@/features/auth/use-with-password";
import { cancelQuery, explainQuery, exportResult, runQuery } from "../databases-api";
import type { Connection, ExplainNode, QueryRun } from "../databases-contracts";
import { confirmFromError, newQueryId, resultSummary } from "../databases-format";
import { databasesKeys } from "../databases-keys";
import { useDeleteSavedQuery, useHistory, useSaveQuery, useSavedQueries, useTree } from "../databases-hooks";
import { TypeToConfirmDialog } from "./change-dialogs";
import { ResultsGrid } from "./results-grid";
import { SqlEditor } from "./sql-editor";

/** Query: SQL in, a result or a plan out, with history and saved queries alongside. */
export function QueryTab({ connection, database }: { connection: Connection; database?: string }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const tree = useTree(connection.id, database ?? "");
  const [sql, setSql] = useState("");
  const [running, setRunning] = useState<string>();
  const [result, setResult] = useState<QueryRun>();
  const [plan, setPlan] = useState<ExplainNode[]>();
  const [error, setError] = useState<string>();
  const [allowWrites, setAllowWrites] = useState(false);
  const [exporting, setExporting] = useState(false);
  // A destructive statement waits here for the database's name to be typed.
  const [confirm, setConfirm] = useState<{ reason: string; confirmName: string; sql: string }>();
  const password = useWithPassword(setError);
  const canWrite = !connection.readOnly && session.data?.role === "admin";
  const names = useMemo(
    () => [...new Set((tree.data?.schemas ?? []).flatMap((s) => [s.name, ...s.tables.map((t) => t.name)]))],
    [tree.data],
  );
  const body = { ...(database ? { database } : {}), sql };

  const run = (typed?: string) => {
    if (sql.trim() === "" || running) return;
    setError(undefined);
    setPlan(undefined);
    void password.run(async () => {
      const queryId = newQueryId();
      setRunning(queryId);
      try {
        setResult(
          await runQuery(
            connection.id,
            { ...body, queryId, ...(canWrite && allowWrites ? { allowWrites: true } : {}), ...(typed ? { confirm: typed } : {}) },
            connection.statementTimeoutMs,
          ),
        );
      } catch (e: unknown) {
        const needed = confirmFromError(e);
        if (!needed) throw e;
        setConfirm({ ...needed, sql });
      } finally {
        setRunning(undefined);
        void queryClient.invalidateQueries({ queryKey: databasesKeys.history(connection.id) });
      }
    });
  };

  const explain = async () => {
    if (sql.trim() === "") return;
    setError(undefined);
    setResult(undefined);
    try {
      setPlan(await explainQuery(connection.id, body, connection.statementTimeoutMs));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Explain failed.");
    }
  };

  const onExport = async (format: "csv" | "json") => {
    setError(undefined);
    setExporting(true);
    try {
      await exportResult(connection.id, { format, ...body }, connection.statementTimeoutMs);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "The export failed.");
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_18rem]">
      <div className="flex min-w-0 flex-col gap-3">
        <SqlEditor value={sql} onChange={setSql} onRun={() => run()} names={names} />
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => run()} isPending={running !== undefined} pendingLabel="Running…">
            <Play aria-hidden className="h-3.5 w-3.5" />
            Run <kbd className="ml-1 text-xs opacity-70">Ctrl+Enter</kbd>
          </Button>
          {running && connection.capabilities.cancel ? (
            <Button size="sm" variant="outline" onClick={() => void cancelQuery(connection.id, running).catch(() => undefined)}>
              <Square aria-hidden className="h-3.5 w-3.5" />
              Cancel
            </Button>
          ) : null}
          {connection.capabilities.explain ? (
            <Button size="sm" variant="outline" onClick={() => void explain()} disabled={running !== undefined}>
              <Workflow aria-hidden className="h-3.5 w-3.5" />
              Explain
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" disabled={exporting || sql.trim() === ""} onClick={() => void onExport("csv")}>
            <Download aria-hidden className="h-3.5 w-3.5" />
            CSV
          </Button>
          <Button size="sm" variant="ghost" disabled={exporting || sql.trim() === ""} onClick={() => void onExport("json")}>
            <Download aria-hidden className="h-3.5 w-3.5" />
            JSON
          </Button>
          {canWrite ? (
            <label className="ml-auto flex items-center gap-2 text-sm">
              <input type="checkbox" checked={allowWrites} onChange={(e) => setAllowWrites(e.target.checked)} />
              Allow changes
            </label>
          ) : (
            <span className="ml-auto text-xs text-muted-foreground">Read-only: changes are refused by the database.</span>
          )}
        </div>
        {canWrite && allowWrites ? (
          <p className="rounded-md bg-amber-soft px-3 py-2 text-sm text-amber-strong">
            Changes are on: INSERT, UPDATE and DELETE really run, after your password. There is no undo.
          </p>
        ) : null}
        {error ? <InlineError>{error}</InlineError> : null}
        {result ? (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-muted-foreground">
              {resultSummary(result)}
              {result.hasMore ? " (only the first 500 rows are shown; Export gives them all)" : ""}
            </p>
            <ResultsGrid columns={result.columns} rows={result.rows} truncated={result.truncated} />
          </div>
        ) : null}
        {plan ? (
          <Panel>
            <PanelHeader title="Query plan" />
            <PanelBody className="pt-2">
              <PlanTree nodes={plan} />
            </PanelBody>
          </Panel>
        ) : null}
      </div>
      <QuerySidebar connectionId={connection.id} sql={sql} onPick={setSql} />
      <ReauthDialog open={password.asking} action="change data in this database" onCancel={password.cancel} onConfirmed={() => void password.retry()} />
      {confirm ? (
        <TypeToConfirmDialog
          reason={confirm.reason}
          confirmName={confirm.confirmName}
          onCancel={() => setConfirm(undefined)}
          onConfirm={(typed) => {
            setConfirm(undefined);
            // Only for the statement that was checked: an edit since needs a new check.
            if (confirm.sql === sql) run(typed);
          }}
        />
      ) : null}
    </div>
  );
}

function PlanTree({ nodes }: { nodes: ExplainNode[] }) {
  return (
    <ul className="flex flex-col gap-1 border-l border-border pl-3 font-mono text-xs">
      {nodes.map((node, i) => (
        <li key={`${node.label}-${String(i)}`}>
          <span className="font-semibold">{node.label}</span>
          {node.detail ? <span className="text-muted-foreground"> {node.detail}</span> : null}
          {node.children.length > 0 ? <PlanTree nodes={node.children} /> : null}
        </li>
      ))}
    </ul>
  );
}

function QuerySidebar({ connectionId, sql, onPick }: { connectionId: string; sql: string; onPick: (sql: string) => void }) {
  const history = useHistory(connectionId);
  const saved = useSavedQueries(connectionId);
  const save = useSaveQuery(connectionId);
  const remove = useDeleteSavedQuery(connectionId);
  const [name, setName] = useState("");

  return (
    <div className="flex flex-col gap-4">
      <Panel>
        <PanelHeader title="Saved queries" />
        <PanelBody className="flex flex-col gap-2 pt-2 text-sm">
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim() && sql.trim()) save.mutate({ name: name.trim(), statement: sql }, { onSuccess: () => setName("") });
            }}
          >
            <input
              aria-label="Name for this query"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Name this query"
              maxLength={100}
              className="h-8 min-w-0 flex-1 rounded-md border border-input bg-surface px-2.5 text-sm"
            />
            <Button size="sm" variant="outline" type="submit" disabled={!name.trim() || !sql.trim()} isPending={save.isPending}>
              <Save aria-hidden className="h-3.5 w-3.5" />
              Save
            </Button>
          </form>
          {save.isError ? <InlineError>{save.error.message}</InlineError> : null}
          {saved.isPending ? <LoadingState /> : null}
          {saved.data?.length === 0 ? <p className="text-muted-foreground">Nothing saved yet.</p> : null}
          <ul className="flex flex-col">
            {saved.data?.map((q) => (
              <li key={q.id} className="flex items-center gap-1">
                <button type="button" onClick={() => onPick(q.statement)} className="min-w-0 flex-1 truncate rounded px-1 py-1 text-left hover:bg-muted" title={q.statement}>
                  {q.name}
                </button>
                <Button size="icon" variant="ghost" aria-label={`Delete ${q.name}`} onClick={() => remove.mutate(q.id)}>
                  <Trash2 aria-hidden className="h-3.5 w-3.5" />
                </Button>
              </li>
            ))}
          </ul>
        </PanelBody>
      </Panel>
      <Panel>
        <PanelHeader title="Your recent queries" />
        <PanelBody className="pt-2 text-sm">
          <p className="mb-2 text-xs text-muted-foreground">Values are hidden (shown as ?) so secrets in a query aren&apos;t kept.</p>
          {history.isPending ? <LoadingState /> : null}
          {history.data?.length === 0 ? <p className="text-muted-foreground">No queries yet.</p> : null}
          <ul className="flex max-h-96 flex-col overflow-auto">
            {history.data?.map((h) => (
              <li key={h.id}>
                <button type="button" onClick={() => onPick(h.statement)} className="w-full truncate rounded px-1 py-1 text-left font-mono text-xs hover:bg-muted" title={h.statement}>
                  {h.statement}
                </button>
              </li>
            ))}
          </ul>
        </PanelBody>
      </Panel>
    </div>
  );
}
