import { Link, useNavigate } from "@tanstack/react-router";
import { KeyRound, Search } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { cn } from "@/lib/cn";
import type { Cell, Connection, KvEntry, KvValue } from "../databases-contracts";
import { useKvDatabases, useKvKeys, useKvValue } from "../databases-hooks";
import { formatBytes, formatTtl, kvDatabaseNumber } from "../nosql-format";
import type { DatabaseSearch } from "./database-page";
import { ResultsGrid } from "./results-grid";

/** The SCAN type filter: Redis's own type names ('' means any). */
const TYPE_FILTERS = [
  { value: "", label: "Any type" },
  { value: "string", label: "String" },
  { value: "hash", label: "Hash" },
  { value: "list", label: "List" },
  { value: "set", label: "Set" },
  { value: "zset", label: "Sorted set" },
  { value: "stream", label: "Stream" },
  { value: "ReJSON-RL", label: "JSON" },
] as const;

/** Browse for key-value stores: keys found by SCAN on the left, the chosen key's value on the right. */
export function KeyValueBrowse({ connection, search }: { connection: Connection; search: DatabaseSearch }) {
  const navigate = useNavigate();
  const database = kvDatabaseNumber(search.database);
  const databases = useKvDatabases(connection.id);
  const [draft, setDraft] = useState("");
  const [pattern, setPattern] = useState("");
  const [type, setType] = useState("");
  const keys = useKvKeys(connection.id, { database, ...(pattern ? { pattern } : {}), ...(type ? { type } : {}) });
  const found = keys.data?.pages.flatMap((p) => p.keys) ?? [];
  const scanned = keys.data?.pages.reduce((sum, p) => sum + p.scanned, 0) ?? 0;
  const unsupported = keys.data?.pages[0]?.unsupported;

  const onFilter = (event: FormEvent) => {
    event.preventDefault();
    setPattern(draft.trim());
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[20rem_minmax(0,1fr)]">
      <Panel className="flex max-h-[75vh] flex-col overflow-hidden">
        <div className="flex flex-col gap-2 border-b border-border p-3">
          {connection.capabilities.listDatabases && (databases.data?.length ?? 0) > 1 ? (
            <Select
              size="sm"
              aria-label="Database"
              value={String(database)}
              onChange={(next) => void navigate({ to: "/databases/$id", params: { id: connection.id }, search: { tab: "browse", database: next, view: "rows" } })}
              options={(databases.data ?? []).map((d) => ({
                value: String(d.index),
                label: `db${d.index}`,
                ...(d.keys !== null ? { detail: `${d.keys} keys` } : {}),
              }))}
            />
          ) : null}
          <form onSubmit={onFilter} className="flex gap-2">
            <input
              aria-label="Key pattern"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="user:*"
              spellCheck={false}
              className="h-8 min-w-0 flex-1 rounded-md border border-input bg-surface px-2.5 font-mono text-sm"
            />
            <Button size="sm" variant="outline" type="submit" aria-label="Find keys">
              <Search aria-hidden className="h-3.5 w-3.5" />
            </Button>
          </form>
          <Select size="sm" aria-label="Key type" value={type} onChange={setType} options={TYPE_FILTERS} />
        </div>
        <nav aria-label="Keys" className="flex-1 overflow-auto p-2 text-sm">
          {keys.isPending ? <LoadingState label="Scanning keys…" /> : null}
          {keys.isError ? <ErrorState message={keys.error.message} /> : null}
          {unsupported ? <p className="p-2 text-muted-foreground">{unsupported}</p> : null}
          {keys.isSuccess && found.length === 0 && !unsupported ? (
            <p className="p-2 text-muted-foreground">{keys.hasNextPage ? "None in this part of the keyspace yet." : "No keys match."}</p>
          ) : null}
          <ul>
            {found.map((k) => {
              const active = search.key === k.ref;
              return (
                <li key={k.ref}>
                  <Link
                    to="/databases/$id"
                    params={{ id: connection.id }}
                    search={{ tab: "browse", database: search.database, key: k.ref, view: "rows" }}
                    aria-current={active ? "page" : undefined}
                    className={cn("flex items-center gap-2 rounded px-2 py-1 hover:bg-muted", active && "bg-muted font-medium")}
                    title={k.name}
                  >
                    <KeyRound aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate font-mono text-xs">{k.name}</span>
                    <span className="text-xs text-muted-foreground">{k.type}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
          {keys.hasNextPage ? (
            <Button size="sm" variant="ghost" className="mt-2 w-full" isPending={keys.isFetchingNextPage} pendingLabel="Scanning…" onClick={() => void keys.fetchNextPage()}>
              Load more
            </Button>
          ) : null}
        </nav>
        {keys.isSuccess && !unsupported ? (
          <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
            {found.length} shown · {scanned} looked at{keys.hasNextPage ? " · more to scan" : " · scan complete"}
          </p>
        ) : null}
      </Panel>
      {search.key ? (
        <KeyValueView key={`${database}:${search.key}`} connection={connection} database={database} keyRef={search.key} />
      ) : (
        <p className="rounded-lg border border-dashed border-border px-5 py-8 text-center text-sm text-muted-foreground">Pick a key to see its value.</p>
      )}
    </div>
  );
}

function KeyValueView({ connection, database, keyRef }: { connection: Connection; database: number; keyRef: string }) {
  const value = useKvValue(connection.id, database, keyRef);
  if (value.isPending) return <LoadingState label="Reading the value…" />;
  if (value.isError) return <ErrorState message={value.error.message} />;
  const first = value.data.pages[0];
  if (!first) return null;
  const entries = value.data.pages.flatMap((p) => p.entries ?? []);

  return (
    <Panel className="flex min-w-0 flex-col gap-3 p-4">
      <div className="flex flex-col gap-1">
        <h2 className="font-mono text-sm font-semibold break-all">{first.name}</h2>
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span>Type: {first.type}</span>
          <span>Expires: {formatTtl(first.ttlMs)}</span>
          {first.length !== null ? <span>{lengthLabel(first)}</span> : null}
          {first.memoryBytes !== null ? <span>Memory: {formatBytes(first.memoryBytes)}</span> : null}
        </p>
      </div>
      {first.type === "none" ? <p className="text-sm text-muted-foreground">This key no longer exists: it expired or was deleted.</p> : null}
      {first.text !== null ? <TextValue value={first} /> : null}
      {first.entries !== null ? <EntriesTable type={first.type} entries={entries} /> : null}
      {value.hasNextPage ? (
        <Button size="sm" variant="outline" className="self-start" isPending={value.isFetchingNextPage} pendingLabel="Loading…" onClick={() => void value.fetchNextPage()}>
          Load more
        </Button>
      ) : null}
    </Panel>
  );
}

function lengthLabel(value: KvValue): string {
  if (value.type === "string" || value.type === "ReJSON-RL") return `Length: ${value.length ?? 0} bytes`;
  return `Items: ${value.length ?? 0}`;
}

/** A string or JSON value: JSON is indented, anything else shown as is. */
function TextValue({ value }: { value: KvValue }) {
  const text = value.text ?? "";
  let shown = text;
  if (!value.truncated) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed !== null && typeof parsed === "object") shown = JSON.stringify(parsed, null, 2);
    } catch {
      // Not JSON: show the text itself.
    }
  }
  return (
    <div className="flex flex-col gap-2">
      {value.binary ? <p className="text-xs text-muted-foreground">Not text: bytes that aren&apos;t UTF-8 are shown as �.</p> : null}
      {value.truncated ? <p className="text-xs text-muted-foreground">Only the start of this value is shown.</p> : null}
      <pre className="max-h-[60vh] overflow-auto rounded-md border border-border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap break-all">{shown}</pre>
    </div>
  );
}

/** Hash, list, set, sorted set and stream items as a table, in the server's order. */
function EntriesTable({ type, entries }: { type: string; entries: KvEntry[] }) {
  const { columns, rows } = entryGrid(type, entries);
  if (entries.length === 0) return <p className="text-sm text-muted-foreground">Empty.</p>;
  return <ResultsGrid columns={columns} rows={rows} truncated={[]} />;
}

function entryGrid(type: string, entries: KvEntry[]): { columns: string[]; rows: Cell[][] } {
  switch (type) {
    case "hash":
      return { columns: ["field", "value"], rows: entries.map((e) => [e.field, e.value]) };
    case "list":
      return { columns: ["index", "value"], rows: entries.map((e) => [e.field, e.value]) };
    case "zset":
      return { columns: ["member", "score"], rows: entries.map((e) => [e.value, e.score]) };
    case "stream":
      return { columns: ["id", "fields"], rows: entries.map((e) => [e.field, JSON.stringify(e.fields ?? {})]) };
    default:
      return { columns: ["member"], rows: entries.map((e) => [e.value]) };
  }
}
