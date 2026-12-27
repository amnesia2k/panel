import { Link, useNavigate } from "@tanstack/react-router";
import { FileJson, Search } from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { Panel } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { cn } from "@/lib/cn";
import type { DocFindRequest } from "../databases-api";
import type { Connection, DocItem } from "../databases-contracts";
import { formatEstimate } from "../databases-format";
import { useDocCollection, useDocTree, useDocuments } from "../databases-hooks";
import { documentCell, documentColumns, jsonProblem, parseDocument, prettyDocument } from "../nosql-format";
import type { DatabaseSearch } from "./database-page";
import { ResultsGrid } from "./results-grid";

/** Browse for document databases: collections on the left, the chosen one's documents on the right. */
export function DocumentBrowse({ connection, search }: { connection: Connection; search: DatabaseSearch }) {
  const tree = useDocTree(connection.id, search.database ?? "");
  const navigate = useNavigate();
  const database = search.database ?? tree.data?.current ?? "";

  return (
    <div className="grid gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
      <Panel className="flex max-h-[75vh] flex-col overflow-hidden">
        {tree.isPending ? <div className="p-4"><LoadingState label="Reading collections…" /></div> : null}
        {tree.isError ? <div className="p-4"><ErrorState message={tree.error.message} /></div> : null}
        {tree.data ? (
          <>
            {tree.data.databases.length > 1 ? (
              <div className="border-b border-border p-3">
                <Select
                  size="sm"
                  aria-label="Database"
                  value={database}
                  onChange={(next) => void navigate({ to: "/databases/$id", params: { id: connection.id }, search: { tab: "browse", database: next, view: "rows" } })}
                  options={tree.data.databases.map((d) => ({ value: d, label: d }))}
                />
              </div>
            ) : null}
            <nav aria-label="Collections" className="flex-1 overflow-auto p-2 text-sm">
              {tree.data.collections.length === 0 ? <p className="p-2 text-muted-foreground">No collections you can read.</p> : null}
              <ul>
                {tree.data.collections.map((c) => {
                  const active = search.collection === c.name;
                  return (
                    <li key={c.name}>
                      <Link
                        to="/databases/$id"
                        params={{ id: connection.id }}
                        search={{ tab: "browse", database: search.database, collection: c.name, view: "rows" }}
                        aria-current={active ? "page" : undefined}
                        className={cn("flex items-center gap-2 rounded px-2 py-1 hover:bg-muted", active && "bg-muted font-medium")}
                      >
                        <FileJson aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate">{c.name}</span>
                        {c.kind !== "collection" ? <span className="text-xs text-muted-foreground">{c.kind}</span> : null}
                        <span className="text-xs text-muted-foreground">{formatEstimate(c.estimatedCount)}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </nav>
          </>
        ) : null}
      </Panel>
      {search.collection ? (
        <DocumentsView key={`${database}.${search.collection}`} connection={connection} database={database} collection={search.collection} />
      ) : (
        <p className="rounded-lg border border-dashed border-border px-5 py-8 text-center text-sm text-muted-foreground">Pick a collection to see its documents.</p>
      )}
    </div>
  );
}

type Layout = "json" | "table";

interface Criteria {
  filter: string;
  sort: string;
  projection: string;
}

const NO_CRITERIA: Criteria = { filter: "", sort: "", projection: "" };

function DocumentsView({ connection, database, collection }: { connection: Connection; database: string; collection: string }) {
  const info = useDocCollection(connection.id, { database, collection });
  const [draft, setDraft] = useState<Criteria>(NO_CRITERIA);
  const [applied, setApplied] = useState<Criteria>(NO_CRITERIA);
  const [layout, setLayout] = useState<Layout>("json");
  const request: DocFindRequest = {
    database,
    collection,
    ...(applied.filter.trim() ? { filter: applied.filter.trim() } : {}),
    ...(applied.sort.trim() ? { sort: applied.sort.trim() } : {}),
    ...(applied.projection.trim() ? { projection: applied.projection.trim() } : {}),
  };
  const documents = useDocuments(connection.id, request, connection.statementTimeoutMs);
  const items = documents.data?.pages.flatMap((p) => p.documents) ?? [];
  const problems = {
    filter: jsonProblem(draft.filter, "object"),
    sort: jsonProblem(draft.sort, "object"),
    projection: jsonProblem(draft.projection, "object"),
  };
  const invalid = Boolean(problems.filter ?? problems.sort ?? problems.projection);

  const onApply = (event: FormEvent) => {
    event.preventDefault();
    if (!invalid) setApplied(draft);
  };

  return (
    <Panel className="flex min-w-0 flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-mono text-sm font-semibold">{collection}</h2>
          {info.data ? (
            <p className="text-xs text-muted-foreground">
              {info.data.estimatedCount !== null ? `about ${info.data.estimatedCount} documents · ` : ""}
              {info.data.indexes.length} {info.data.indexes.length === 1 ? "index" : "indexes"}
              {info.data.indexes.length > 0 ? `: ${info.data.indexes.map((i) => i.name).join(", ")}` : ""}
            </p>
          ) : null}
        </div>
        <div className="flex gap-1 rounded-md border border-border p-0.5 text-sm" role="group" aria-label="Show documents as">
          {(["json", "table"] as const).map((l) => (
            <button
              key={l}
              type="button"
              aria-pressed={layout === l}
              onClick={() => setLayout(l)}
              className={cn("rounded px-3 py-1", layout === l ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground")}
            >
              {l === "json" ? "JSON" : "Table"}
            </button>
          ))}
        </div>
      </div>
      <form onSubmit={onApply} className="grid gap-2 md:grid-cols-[2fr_1fr_1fr_auto] md:items-start">
        <CriteriaInput label="Filter" placeholder='{ "status": "active" }' value={draft.filter} problem={problems.filter} onChange={(filter) => setDraft({ ...draft, filter })} />
        <CriteriaInput label="Sort" placeholder='{ "createdAt": -1 }' value={draft.sort} problem={problems.sort} onChange={(sort) => setDraft({ ...draft, sort })} />
        <CriteriaInput
          label="Projection"
          placeholder='{ "name": 1, "email": 1 }'
          value={draft.projection}
          problem={problems.projection}
          onChange={(projection) => setDraft({ ...draft, projection })}
          list={info.data?.fields}
        />
        <Button size="sm" type="submit" disabled={invalid} className="md:mt-6">
          <Search aria-hidden className="h-3.5 w-3.5" />
          Apply
        </Button>
      </form>
      {documents.isPending ? <LoadingState label="Reading documents…" /> : null}
      {documents.isError ? <InlineError>{documents.error.message}</InlineError> : null}
      {documents.isSuccess && items.length === 0 ? <p className="text-sm text-muted-foreground">No documents match.</p> : null}
      {items.length > 0 ? (layout === "json" ? <DocumentCards items={items} /> : <DocumentTable items={items} />) : null}
      {documents.hasNextPage ? (
        <Button size="sm" variant="outline" className="self-start" isPending={documents.isFetchingNextPage} pendingLabel="Loading…" onClick={() => void documents.fetchNextPage()}>
          Next 100
        </Button>
      ) : null}
    </Panel>
  );
}

interface CriteriaInputProps {
  label: string;
  placeholder: string;
  value: string;
  problem?: string;
  onChange: (value: string) => void;
  /** Field names seen in the collection, shown as a hint. */
  list?: string[];
}

function CriteriaInput({ label, placeholder, value, problem, onChange, list }: CriteriaInputProps) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-sm">
      <span className="font-medium">{label}</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        spellCheck={false}
        aria-invalid={problem ? true : undefined}
        className={cn("h-8 rounded-md border bg-surface px-2.5 font-mono text-xs", problem ? "border-danger" : "border-input")}
      />
      {problem ? <span className="text-xs text-danger">{problem}</span> : null}
      {!problem && list && list.length > 0 ? <span className="truncate text-xs text-muted-foreground">Fields: {list.join(", ")}</span> : null}
    </label>
  );
}

function DocumentCards({ items }: { items: DocItem[] }) {
  return (
    <ul className="flex max-h-[65vh] flex-col gap-2 overflow-auto">
      {items.map((doc, i) => (
        <li key={`${doc.id}-${String(i)}`} className="rounded-md border border-border bg-muted/40">
          <pre className="overflow-auto p-3 font-mono text-xs whitespace-pre-wrap break-all">{prettyDocument(doc)}</pre>
          {doc.truncated ? <p className="border-t border-border px-3 py-1 text-xs text-muted-foreground">Cut short: this document is too large to show whole.</p> : null}
        </li>
      ))}
    </ul>
  );
}

function DocumentTable({ items }: { items: DocItem[] }) {
  const { columns, rows } = useMemo(() => {
    const cols = documentColumns(items);
    const rows = items.map((doc) => {
      const parsed = parseDocument(doc);
      return cols.map((c) => documentCell(parsed, c));
    });
    return { columns: cols, rows };
  }, [items]);
  return <ResultsGrid columns={columns} rows={rows} truncated={[]} />;
}
