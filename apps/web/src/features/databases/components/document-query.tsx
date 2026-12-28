import { useQueryClient } from "@tanstack/react-query";
import { Play } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { Select } from "@/components/ui/select";
import { useSession } from "@/features/auth/auth-hooks";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { useWithPassword } from "@/features/auth/use-with-password";
import { runDocQuery } from "../databases-api";
import { DOC_OPERATIONS, type Connection, type DocOperation, type DocQueryRun } from "../databases-contracts";
import { confirmFromError } from "../databases-format";
import { databasesKeys } from "../databases-keys";
import { useDocTree } from "../databases-hooks";
import { jsonProblem, prettyDocument } from "../nosql-format";
import { TypeToConfirmDialog } from "./change-dialogs";
import { SqlEditor } from "./sql-editor";

/** What each operation takes, as a starting point in the editor. */
const TEMPLATES: Record<DocOperation, string> = {
  find: '{\n  "filter": {},\n  "sort": { "_id": -1 },\n  "projection": {},\n  "limit": 20\n}',
  aggregate: '[\n  { "$match": {} },\n  { "$group": { "_id": "$status", "count": { "$sum": 1 } } }\n]',
  count: "{}",
};

const OPERATION_LABEL: Record<DocOperation, string> = { find: "find", aggregate: "aggregate", count: "countDocuments" };

/**
 * CouchDB's Mango query, run with _find: a selector, the fields to return,
 * a sort and a limit. Sorting on anything but _id needs an index on it.
 */
const MANGO_TEMPLATE = '{\n  "selector": { "_id": { "$gt": null } },\n  "fields": [],\n  "limit": 20\n}';

/** Query for document databases: find, aggregate or count on one collection, as JSON. */
export function DocumentQuery({ connection, database, collection: initial }: { connection: Connection; database?: string; collection?: string }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const tree = useDocTree(connection.id, database ?? "");
  // CouchDB: only Mango's find, which can't write, so no write switch either.
  const mango = connection.capabilities.languages?.includes("mango") === true;
  const [picked, setPicked] = useState(initial ?? "");
  const [operation, setOperation] = useState<DocOperation>("find");
  const [body, setBody] = useState(mango ? MANGO_TEMPLATE : TEMPLATES.find);
  const [result, setResult] = useState<DocQueryRun>();
  const [error, setError] = useState<string>();
  const [running, setRunning] = useState(false);
  const [allowWrites, setAllowWrites] = useState(false);
  const password = useWithPassword(setError);
  const canWrite = !connection.readOnly && session.data?.role === "admin" && !mango;
  const collection = picked || tree.data?.collections[0]?.name || "";
  const problem = jsonProblem(body, operation === "aggregate" ? "array" : "object", false);

  const pickOperation = (next: string) => {
    const op = next as DocOperation;
    // Swap the example only when the text is still an untouched example.
    if (Object.values(TEMPLATES).includes(body) || body.trim() === "") setBody(TEMPLATES[op]);
    setOperation(op);
  };

  // A pipeline with $out: the API asks for the database's name first.
  const [confirm, setConfirm] = useState<{ reason: string; confirmName: string; body: string }>();

  const run = (typed?: string) => {
    if (running || problem || collection === "") return;
    setError(undefined);
    const sent = body;
    void password.run(async () => {
      setRunning(true);
      try {
        setResult(
          await runDocQuery(
            connection.id,
            {
              ...(database ? { database } : {}),
              collection,
              operation,
              body: sent,
              ...(canWrite && allowWrites ? { allowWrites: true } : {}),
              ...(typed !== undefined ? { confirm: typed } : {}),
            },
            connection.statementTimeoutMs,
          ),
        );
      } catch (e: unknown) {
        const needed = confirmFromError(e);
        if (!needed) throw e;
        setConfirm({ ...needed, body: sent });
      } finally {
        setRunning(false);
        void queryClient.invalidateQueries({ queryKey: databasesKeys.history(connection.id) });
      }
    });
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-muted-foreground">{mango ? "Database" : "db."}</span>
        <div className="w-56">
          <Select
            size="sm"
            mono
            aria-label="Collection"
            value={collection}
            onChange={setPicked}
            placeholder={tree.isPending ? "Reading collections…" : "No collections"}
            options={(tree.data?.collections ?? []).map((c) => ({ value: c.name, label: c.name }))}
          />
        </div>
        {mango ? (
          <span className="text-sm text-muted-foreground">_find (Mango)</span>
        ) : (
          <>
            <span className="text-sm text-muted-foreground">.</span>
            <div className="w-44">
              <Select size="sm" mono aria-label="Operation" value={operation} onChange={pickOperation} options={DOC_OPERATIONS.map((o) => ({ value: o, label: OPERATION_LABEL[o] }))} />
            </div>
          </>
        )}
      </div>
      <SqlEditor value={body} onChange={setBody} onRun={() => run()} names={[]} language="json" label={operation === "aggregate" ? "Pipeline (JSON)" : "Query (JSON)"} />
      {problem && body.trim() !== "" ? <p className="text-xs text-danger">{problem}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => run()} isPending={running} pendingLabel="Running…" disabled={Boolean(problem) || collection === ""}>
          <Play aria-hidden className="h-3.5 w-3.5" />
          Run <kbd className="ml-1 text-xs opacity-70">Ctrl+Enter</kbd>
        </Button>
        <span className="text-xs text-muted-foreground">
          Stops after {Math.round(connection.statementTimeoutMs / 1000)} s{mango ? "" : " (maxTimeMS)"}.
        </span>
        {canWrite ? (
          <label className="ml-auto flex items-center gap-2 text-sm">
            <input type="checkbox" checked={allowWrites} onChange={(e) => setAllowWrites(e.target.checked)} />
            Allow $out and $merge
          </label>
        ) : mango ? (
          <span className="ml-auto text-xs text-muted-foreground">_find only reads; change documents from Browse.</span>
        ) : (
          <span className="ml-auto text-xs text-muted-foreground">Read-only: pipelines that write ($out, $merge) are refused.</span>
        )}
      </div>
      {canWrite && allowWrites ? (
        <p className="rounded-md bg-amber-soft px-3 py-2 text-sm text-amber-strong">
          Changes are on: a pipeline ending in $out or $merge really writes into a collection, after your password. There is no undo.
        </p>
      ) : null}
      {error ? <InlineError>{error}</InlineError> : null}
      {result ? <QueryResult result={result} /> : null}
      <ReauthDialog open={password.asking} action="change data in this database" onCancel={password.cancel} onConfirmed={() => void password.retry()} />
      {confirm ? (
        <TypeToConfirmDialog
          reason={confirm.reason}
          confirmName={confirm.confirmName}
          onCancel={() => setConfirm(undefined)}
          onConfirm={(name) => {
            setConfirm(undefined);
            // Only the pipeline the warning was about: an edited one is checked again.
            if (confirm.body === body) run(name);
          }}
        />
      ) : null}
    </div>
  );
}

function QueryResult({ result }: { result: DocQueryRun }) {
  if (result.count !== null) {
    return (
      <p className="text-sm">
        <strong>{result.count}</strong> matching documents <span className="text-muted-foreground">({result.durationMs} ms)</span>
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-muted-foreground">
        {result.documents.length} {result.documents.length === 1 ? "document" : "documents"} in {result.durationMs} ms
        {result.hasMore ? " (only the first ones are shown: add a $limit or narrow the filter)" : ""}
        {result.wrote ? " · the pipeline wrote its output" : ""}
      </p>
      <ul className="flex max-h-[60vh] flex-col gap-2 overflow-auto">
        {result.documents.map((doc, i) => (
          <li key={`${doc.id}-${String(i)}`} className="rounded-md border border-border bg-muted/40">
            <pre className="overflow-auto p-3 font-mono text-xs whitespace-pre-wrap break-all">{prettyDocument(doc)}</pre>
          </li>
        ))}
      </ul>
    </div>
  );
}
