import { useQueryClient } from "@tanstack/react-query";
import { Play } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { useSession } from "@/features/auth/auth-hooks";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { useWithPassword } from "@/features/auth/use-with-password";
import { cn } from "@/lib/cn";
import { runCypher } from "../databases-api";
import type { Connection, CypherRun } from "../databases-contracts";
import { confirmFromError, resultSummary } from "../databases-format";
import { databasesKeys } from "../databases-keys";
import { useGraphSchema } from "../databases-hooks";
import { TypeToConfirmDialog } from "./change-dialogs";
import { CypherGuide } from "./databases-guides";
import { GraphView } from "./graph-view";
import { ResultsGrid } from "./results-grid";
import { SqlEditor } from "./sql-editor";

const STARTER = "MATCH (n) RETURN n LIMIT 25";

type Layout = "table" | "graph";

/** Query for graph databases: Cypher in a READ transaction, or a WRITE one for an admin who asks. */
export function GraphQuery({ connection, database }: { connection: Connection; database?: string }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const schema = useGraphSchema(connection.id, database ?? "");
  const [query, setQuery] = useState(STARTER);
  const [result, setResult] = useState<CypherRun>();
  const [layout, setLayout] = useState<Layout>("table");
  const [error, setError] = useState<string>();
  const [running, setRunning] = useState(false);
  const [allowWrites, setAllowWrites] = useState(false);
  const [confirm, setConfirm] = useState<{ reason: string; confirmName: string; query: string }>();
  const password = useWithPassword(setError);
  const canWrite = !connection.readOnly && session.data?.role === "admin";
  const names = [...(schema.data?.labels ?? []), ...(schema.data?.relationshipTypes ?? [])].map((n) => n.name).concat(schema.data?.propertyKeys ?? []);

  const run = (typed?: string) => {
    if (running || query.trim() === "") return;
    setError(undefined);
    const sent = query;
    const send = async () => {
      setRunning(true);
      try {
        const next = await runCypher(
          connection.id,
          {
            ...(database ? { database } : {}),
            query: sent,
            ...(canWrite && allowWrites ? { allowWrites: true } : {}),
            ...(typed !== undefined ? { confirm: typed } : {}),
          },
          connection.statementTimeoutMs,
        );
        setResult(next);
        if (next.nodes.length === 0) setLayout("table");
      } catch (e: unknown) {
        const needed = confirmFromError(e);
        if (!needed) throw e;
        setConfirm({ ...needed, query: sent });
      } finally {
        setRunning(false);
        void queryClient.invalidateQueries({ queryKey: databasesKeys.history(connection.id) });
      }
    };
    // A write asks for the password again when the API says so (1006).
    void password.run(send);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex justify-end">
        <CypherGuide />
      </div>
      <SqlEditor value={query} onChange={setQuery} onRun={() => run()} names={names} label="Cypher" />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => run()} isPending={running} pendingLabel="Running…" disabled={query.trim() === ""}>
          <Play aria-hidden className="h-3.5 w-3.5" />
          Run <kbd className="ml-1 text-xs opacity-70">Ctrl+Enter</kbd>
        </Button>
        <span className="text-xs text-muted-foreground">Stops after {Math.round(connection.statementTimeoutMs / 1000)} s.</span>
        {canWrite ? (
          <label className="ml-auto flex items-center gap-2 text-sm">
            <input type="checkbox" checked={allowWrites} onChange={(e) => setAllowWrites(e.target.checked)} />
            Allow writes
          </label>
        ) : (
          <span className="ml-auto text-xs text-muted-foreground">Read-only: Neo4j refuses CREATE, MERGE, SET and DELETE here.</span>
        )}
      </div>
      {canWrite && allowWrites ? (
        <p className="rounded-md bg-amber-soft px-3 py-2 text-sm text-amber-strong">
          Writes are on: the query runs in a write transaction after your password, and is committed. There is no undo.
        </p>
      ) : null}
      {error ? <InlineError>{error}</InlineError> : null}
      {result ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
            <span>
              {resultSummary(result)}
              {result.wrote ? " · committed" : ""}
            </span>
            {result.nodes.length > 0 ? (
              <div role="group" aria-label="Show as" className="ml-auto flex gap-1">
                {(["table", "graph"] as const).map((l) => (
                  <button
                    key={l}
                    type="button"
                    aria-pressed={layout === l}
                    onClick={() => setLayout(l)}
                    className={cn("rounded px-2 py-1 text-xs", layout === l ? "bg-muted font-medium text-foreground" : "hover:bg-muted")}
                  >
                    {l === "table" ? "Table" : "Graph"}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          {layout === "graph" ? (
            <GraphView nodes={result.nodes} relationships={result.relationships} label="The query's nodes and relationships" />
          ) : (
            <ResultsGrid columns={result.columns} rows={result.rows} truncated={result.truncated} />
          )}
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
            // Only the query the warning was about: an edited one is checked again.
            if (confirm.query === query) run(name);
          }}
        />
      ) : null}
    </div>
  );
}
