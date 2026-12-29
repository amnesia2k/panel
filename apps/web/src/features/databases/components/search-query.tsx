import { Play } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import type { Connection } from "../databases-contracts";
import { runSearchQuery } from "../models-api";
import type { SearchQueryRun } from "../models-contracts";
import { useSearchIndices } from "../models-hooks";
import { jsonProblem } from "../nosql-format";
import { HitCards } from "./search-browse";
import { SqlEditor } from "./sql-editor";

/** A _search body to start from: every document, best match first. */
const TEMPLATE = '{\n  "query": { "match_all": {} },\n  "size": 20,\n  "sort": [{ "_score": "desc" }]\n}';

/**
 * Query for search engines: a query DSL body run with _search on an index
 * (or a pattern such as logs-*). Only _search runs here, so the editor can
 * read but never change anything; changes go through Browse.
 */
export function SearchQuery({ connection, index: initial }: { connection: Connection; index?: string }) {
  const tree = useSearchIndices(connection.id);
  const [index, setIndex] = useState(initial ?? "");
  const [body, setBody] = useState(TEMPLATE);
  const [result, setResult] = useState<SearchQueryRun>();
  const [error, setError] = useState<string>();
  const [running, setRunning] = useState(false);
  const target = index.trim() || tree.data?.indices.find((i) => !i.hidden)?.name || "";
  const problem = jsonProblem(body, "object", false);

  const run = async () => {
    if (running || problem || target === "") return;
    setError(undefined);
    setRunning(true);
    try {
      setResult(await runSearchQuery(connection.id, { index: target, searchBody: body }, connection.statementTimeoutMs));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "The search failed.");
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <label className="flex max-w-md flex-col gap-1 text-sm">
        <span className="font-medium">Index or pattern</span>
        <input
          value={index}
          onChange={(e) => setIndex(e.target.value)}
          placeholder={target || "logs-*"}
          list="search-query-indices"
          spellCheck={false}
          className="h-8 rounded-md border border-input bg-surface px-2.5 font-mono text-xs"
        />
        <datalist id="search-query-indices">
          {(tree.data?.indices ?? []).map((i) => (
            <option key={i.name} value={i.name} />
          ))}
        </datalist>
      </label>
      <SqlEditor value={body} onChange={setBody} onRun={() => void run()} names={[]} language="json" label="Query DSL (JSON)" />
      {problem && body.trim() !== "" ? <p className="text-xs text-danger">{problem}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => void run()} isPending={running} pendingLabel="Running…" disabled={Boolean(problem) || target === ""}>
          <Play aria-hidden className="h-3.5 w-3.5" />
          Run <kbd className="ml-1 text-xs opacity-70">Ctrl+Enter</kbd>
        </Button>
        <span className="text-xs text-muted-foreground">
          Runs _search only, stopped after {Math.round(connection.statementTimeoutMs / 1000)} s. Up to 100 hits come back; aggregations come back whole.
        </span>
      </div>
      {error ? <InlineError>{error}</InlineError> : null}
      {result ? <SearchResult result={result} /> : null}
    </div>
  );
}

function SearchResult({ result }: { result: SearchQueryRun }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-muted-foreground">
        {result.total !== null ? `${result.totalExact ? "" : "at least "}${result.total} matching, ` : ""}
        {result.hits.length} shown in {result.durationMs} ms
        {result.tookMs !== null ? ` (the engine took ${result.tookMs} ms)` : ""}
      </p>
      {result.aggregations ? (
        <section className="flex flex-col gap-1">
          <h3 className="text-sm font-medium">Aggregations</h3>
          <pre className="max-h-80 overflow-auto rounded-md border border-border bg-muted/40 p-3 font-mono text-xs">{result.aggregations}</pre>
        </section>
      ) : null}
      {result.hits.length > 0 ? <HitCards items={result.hits} /> : null}
    </div>
  );
}
