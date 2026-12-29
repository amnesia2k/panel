import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Download, Plus, Table2, Trash2, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { Panel } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { useSession } from "@/features/auth/auth-hooks";
import { cn } from "@/lib/cn";
import { applyChange, exportResult, previewChange, type RowsRequest } from "../databases-api";
import { FILTER_OPS, type Cell, type ChangeRequest, type Connection, type FilterOp, type RowFilter, type TableInfo } from "../databases-contracts";
import { cutColumnsByRow, formatEstimate, resultSummary, ROW_CHANGE_ENGINES, rowKeyFor, rowsChangedText } from "../databases-format";
import { databasesKeys } from "../databases-keys";
import { useRows, useTable, useTree } from "../databases-hooks";
import { CellEditDialog, ChangeDialog, InsertRowDialog } from "./change-dialogs";
import { WideColumnGuide } from "./databases-guides";
import type { DatabaseSearch } from "./database-page";
import { ResultsGrid } from "./results-grid";

const FILTER_LABEL: Record<FilterOp, string> = {
  eq: "=",
  ne: "≠",
  lt: "<",
  le: "≤",
  gt: ">",
  ge: "≥",
  contains: "contains",
  null: "is NULL",
  notnull: "is not NULL",
};

/** Browse: the database's tables on the left, the chosen table's rows or structure on the right. */
export function BrowseTab({ connection, search }: { connection: Connection; search: DatabaseSearch }) {
  const tree = useTree(connection.id, search.database ?? "");
  const navigate = useNavigate();
  const database = search.database ?? tree.data?.current ?? "";
  const ref = search.table && search.schema !== undefined ? { database, schema: search.schema, table: search.table } : undefined;

  return (
    <div className="grid gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
      <Panel className="flex max-h-[75vh] flex-col overflow-hidden">
        {tree.isPending ? <div className="p-4"><LoadingState label="Reading tables…" /></div> : null}
        {tree.isError ? <div className="p-4"><ErrorState message={tree.error.message} /></div> : null}
        {tree.data ? (
          <>
            {connection.capabilities.listDatabases && tree.data.databases.length > 1 ? (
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
            <nav aria-label="Tables" className="flex-1 overflow-auto p-2 text-sm">
              {tree.data.schemas.length === 0 ? <p className="p-2 text-muted-foreground">No tables you can read.</p> : null}
              {tree.data.schemas.map((schema) => (
                <div key={schema.name} className="mb-2">
                  {connection.capabilities.schemas ? <p className="px-2 py-1 text-xs font-semibold text-muted-foreground uppercase">{schema.name}</p> : null}
                  <ul>
                    {schema.tables.map((t) => {
                      const active = search.table === t.name && search.schema === schema.name;
                      return (
                        <li key={t.name}>
                          <Link
                            to="/databases/$id"
                            params={{ id: connection.id }}
                            search={{ tab: "browse", database: search.database, schema: schema.name, table: t.name, view: search.view }}
                            aria-current={active ? "page" : undefined}
                            className={cn("flex items-center gap-2 rounded px-2 py-1 hover:bg-muted", active && "bg-muted font-medium")}
                          >
                            <Table2 aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            <span className="min-w-0 flex-1 truncate">{t.name}</span>
                            {t.kind !== "table" ? <span className="text-xs text-muted-foreground">view</span> : null}
                            <span className="text-xs text-muted-foreground">{formatEstimate(t.estimatedRows)}</span>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </nav>
          </>
        ) : null}
      </Panel>
      {ref ? (
        <TableView key={`${ref.database}.${ref.schema}.${ref.table}`} connection={connection} tableRef={ref} search={search} />
      ) : (
        <p className="rounded-lg border border-dashed border-border px-5 py-8 text-center text-sm text-muted-foreground">Pick a table to see its rows.</p>
      )}
    </div>
  );
}

interface TableRef {
  database: string;
  schema: string;
  table: string;
}

function TableView({ connection, tableRef, search }: { connection: Connection; tableRef: TableRef; search: DatabaseSearch }) {
  const info = useTable(connection.id, tableRef);
  return (
    <Panel className="flex min-w-0 flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-mono text-sm font-semibold">
          {connection.capabilities.schemas ? `${tableRef.schema}.` : ""}
          {tableRef.table}
        </h2>
        <div className="flex gap-1 rounded-md border border-border p-0.5 text-sm">
          {(["rows", "structure"] as const).map((v) => (
            <Link
              key={v}
              to="/databases/$id"
              params={{ id: connection.id }}
              search={{ ...search, view: v }}
              aria-current={search.view === v ? "page" : undefined}
              className={cn("rounded px-3 py-1", search.view === v ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground")}
            >
              {v === "rows" ? "Rows" : "Structure"}
            </Link>
          ))}
        </div>
      </div>
      {info.isPending ? <LoadingState label="Reading the table…" /> : null}
      {info.isError ? <ErrorState message={info.error.message} /> : null}
      {info.data && search.view === "rows" ? <RowsView connection={connection} tableRef={tableRef} info={info.data} /> : null}
      {info.data && search.view === "structure" ? <StructureView connection={connection} tableRef={tableRef} info={info.data} /> : null}
    </Panel>
  );
}

function RowsView({ connection, tableRef, info }: { connection: Connection; tableRef: TableRef; info: TableInfo }) {
  const [sort, setSort] = useState<{ column: string; dir: "asc" | "desc" }>();
  const [filters, setFilters] = useState<RowFilter[]>([]);
  const [draft, setDraft] = useState<RowFilter>({ column: info.columns[0]?.name ?? "", op: "eq", filterText: "" });
  // Cursors of the pages before this one, so Previous can go back with keyset paging.
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const [exportError, setExportError] = useState<string>();
  const [exporting, setExporting] = useState(false);
  const cursor = cursors[cursors.length - 1];
  const request: RowsRequest = {
    ...tableRef,
    ...(sort ? { sort: sort.column } : {}),
    dir: sort?.dir ?? "asc",
    filters,
    ...(cursor ? { cursor } : {}),
  };
  const rows = useRows(connection.id, request, connection.statementTimeoutMs);
  const session = useSession();
  const queryClient = useQueryClient();
  // Changing rows: admins, on a read-write connection, in a table (not a view).
  const canEdit = session.data?.role === "admin" && !connection.readOnly && info.kind === "table" && ROW_CHANGE_ENGINES.has(connection.engine);
  const hasKey = info.primaryKey.length > 0;
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [editing, setEditing] = useState<{ row: number; column: number }>();
  const [inserting, setInserting] = useState(false);
  const [change, setChange] = useState<{ request: ChangeRequest; title: string }>();
  const [notice, setNotice] = useState<string>();
  const target = { ...(tableRef.database ? { database: tableRef.database } : {}), schema: tableRef.schema, table: tableRef.table };
  const cutByRow = rows.data ? cutColumnsByRow(rows.data.truncated) : new Map<number, Set<number>>();
  const keyOf = (r: number) => (rows.data ? rowKeyFor(rows.data.columns, rows.data.rows[r] ?? [], info.primaryKey, cutByRow.get(r)) : undefined);

  const startEdit = (row: number, column: number) => {
    setNotice(undefined);
    if (!keyOf(row)) {
      setNotice("This row can't be picked out (its key is empty or too long to show). Change it from the Query tab.");
      return;
    }
    if (cutByRow.get(row)?.has(column)) {
      setNotice("This value is too long to edit here (cut at 64 KB on screen). Change it from the Query tab.");
      return;
    }
    setEditing({ row, column });
  };
  const onEdited = (value: Cell) => {
    if (!editing || !rows.data) return;
    const key = keyOf(editing.row);
    const column = rows.data.columns[editing.column];
    setEditing(undefined);
    if (!key || column === undefined) return;
    setChange({ request: { kind: "row.update", ...target, key, set: [{ column, cellValue: value }] }, title: `Change ${column}` });
  };
  const deleteSelected = () => {
    const keys = [...selected].map(keyOf);
    if (keys.some((key) => key === undefined)) {
      setNotice("One of the chosen rows can't be picked out by its key. Delete it from the Query tab.");
      return;
    }
    const rowsToDelete = keys.flatMap((key) => (key ? [{ key }] : []));
    setChange({
      request: { kind: "row.delete", ...target, rows: rowsToDelete },
      title: `Delete ${String(rowsToDelete.length)} ${rowsToDelete.length === 1 ? "row" : "rows"}`,
    });
  };
  const onChanged = (count: number) => {
    setChange(undefined);
    setSelected(new Set());
    setNotice(`Saved: ${rowsChangedText(count)}.`);
    void queryClient.invalidateQueries({ queryKey: [...databasesKeys.connection(connection.id), "rows"] });
  };

  const restart = () => {
    setCursors([undefined]);
    setSelected(new Set());
  };
  const onSort = (column: string) => {
    setSort((prev) => (prev?.column === column ? (prev.dir === "asc" ? { column, dir: "desc" } : undefined) : { column, dir: "asc" }));
    restart();
  };
  const addFilter = () => {
    if (!draft.column) return;
    const needsText = draft.op !== "null" && draft.op !== "notnull";
    setFilters((prev) => [...prev, needsText ? draft : { column: draft.column, op: draft.op }]);
    setDraft({ ...draft, filterText: "" });
    restart();
  };
  const onExport = async (format: "csv" | "json") => {
    setExportError(undefined);
    setExporting(true);
    try {
      await exportResult(connection.id, { format, database: tableRef.database || undefined, schema: tableRef.schema, table: tableRef.table }, connection.statementTimeoutMs);
    } catch (error: unknown) {
      setExportError(error instanceof Error ? error.message : "The export failed.");
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {info.wideColumn ? <WideColumnHint wideColumn={info.wideColumn} /> : null}
      <div className="flex flex-wrap items-end gap-2 text-sm">
        <Select
          size="sm"
          aria-label="Filter column"
          value={draft.column}
          onChange={(column) => setDraft({ ...draft, column })}
          options={info.columns.map((c) => ({ value: c.name, label: c.name }))}
          className="w-44"
        />
        <Select
          size="sm"
          aria-label="Filter test"
          value={draft.op}
          onChange={(op) => setDraft({ ...draft, op: op as FilterOp })}
          options={FILTER_OPS.map((op) => ({ value: op, label: FILTER_LABEL[op] }))}
          className="w-32"
        />
        {draft.op !== "null" && draft.op !== "notnull" ? (
          <input
            aria-label="Filter value"
            value={draft.filterText ?? ""}
            onChange={(e) => setDraft({ ...draft, filterText: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter") addFilter();
            }}
            className="h-8 w-44 rounded-md border border-input bg-surface px-2.5 font-mono text-xs"
          />
        ) : null}
        <Button size="sm" variant="outline" onClick={addFilter}>
          <Plus aria-hidden className="h-3.5 w-3.5" />
          Filter
        </Button>
        <div className="ml-auto flex gap-1">
          {canEdit ? (
            <Button size="sm" variant="outline" onClick={() => setInserting(true)}>
              <Plus aria-hidden className="h-3.5 w-3.5" />
              New row
            </Button>
          ) : null}
          {canEdit && selected.size > 0 ? (
            <Button size="sm" variant="danger" onClick={deleteSelected}>
              <Trash2 aria-hidden className="h-3.5 w-3.5" />
              Delete {selected.size}
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" disabled={exporting} onClick={() => void onExport("csv")}>
            <Download aria-hidden className="h-3.5 w-3.5" />
            CSV
          </Button>
          <Button size="sm" variant="ghost" disabled={exporting} onClick={() => void onExport("json")}>
            <Download aria-hidden className="h-3.5 w-3.5" />
            JSON
          </Button>
        </div>
      </div>
      {filters.length > 0 ? (
        <ul className="flex flex-wrap gap-2 text-xs">
          {filters.map((f, i) => (
            <li key={`${f.column}-${f.op}-${f.filterText ?? ""}-${String(i)}`} className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-1 font-mono">
              {f.column} {FILTER_LABEL[f.op]} {f.filterText ?? ""}
              <button
                type="button"
                aria-label="Remove filter"
                onClick={() => {
                  setFilters((prev) => prev.filter((_, j) => j !== i));
                  restart();
                }}
              >
                <X aria-hidden className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {exportError ? <InlineError>{exportError}</InlineError> : null}
      {canEdit && !hasKey ? (
        <p className="text-xs text-muted-foreground">
          This table has no primary key, so its rows can&apos;t be picked out one by one here. Add rows, or change them from the Query tab with a WHERE.
        </p>
      ) : null}
      {canEdit && hasKey ? <p className="text-xs text-muted-foreground">Double-click a cell to change it; tick rows to delete them.</p> : null}
      {notice ? <p className="rounded-md bg-muted px-3 py-2 text-sm">{notice}</p> : null}
      {rows.isPending ? <LoadingState label="Reading rows…" /> : null}
      {rows.isError ? <ErrorState message={rows.error.message} /> : null}
      {rows.data ? (
        <>
          <ResultsGrid
            columns={rows.data.columns}
            rows={rows.data.rows}
            truncated={rows.data.truncated}
            sort={sort}
            onSort={onSort}
            selection={
              canEdit && hasKey
                ? {
                    selected,
                    onToggle: (r) =>
                      setSelected((prev) => {
                        const next = new Set(prev);
                        if (next.has(r)) next.delete(r);
                        else next.add(r);
                        return next;
                      }),
                    onToggleAll: () =>
                      setSelected((prev) => (prev.size === rows.data.rows.length ? new Set() : new Set(rows.data.rows.map((_, i) => i)))),
                  }
                : undefined
            }
            onEditCell={canEdit && hasKey ? startEdit : undefined}
          />
          <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
            <span>
              Page {cursors.length} · {resultSummary(rows.data)}
              {rows.isFetching ? " · loading…" : ""}
            </span>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={cursors.length === 1}
                onClick={() => {
                  setSelected(new Set());
                  setCursors((prev) => prev.slice(0, -1));
                }}
              >
                Previous
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!rows.data.nextCursor}
                onClick={() => {
                  const next = rows.data.nextCursor;
                  setSelected(new Set());
                  if (next) setCursors((prev) => [...prev, next]);
                }}
              >
                Next
              </Button>
            </div>
          </div>
        </>
      ) : null}
      {editing && rows.data ? (
        <CellEditDialog
          column={rows.data.columns[editing.column] ?? ""}
          value={rows.data.rows[editing.row]?.[editing.column] ?? null}
          nullable={info.columns.find((c) => c.name === rows.data.columns[editing.column])?.nullable ?? true}
          onNext={onEdited}
          onCancel={() => setEditing(undefined)}
        />
      ) : null}
      {inserting ? (
        <InsertRowDialog
          info={info}
          onCancel={() => setInserting(false)}
          onNext={(values) => {
            setInserting(false);
            setChange({ request: { kind: "row.insert", ...target, set: values }, title: `New row in ${tableRef.table}` });
          }}
        />
      ) : null}
      {change ? (
        <ChangeDialog
          previewKey={[connection.id, change.request]}
          loadPreview={() => previewChange(connection.id, change.request, connection.statementTimeoutMs)}
          apply={(confirm) => applyChange(connection.id, { ...change.request, ...(confirm !== undefined ? { confirm } : {}) }, connection.statementTimeoutMs)}
          title={change.title}
          actionLabel={change.request.kind === "row.delete" ? "Delete" : "Save"}
          danger={change.request.kind === "row.delete"}
          onDone={onChanged}
          onCancel={() => setChange(undefined)}
        />
      ) : null}
    </div>
  );
}

function StructureView({ connection, tableRef, info }: { connection: Connection; tableRef: TableRef; info: TableInfo }) {
  return (
    <div className="flex flex-col gap-5 text-sm">
      <section>
        <h3 className="mb-2 font-semibold">Columns</h3>
        <div className="overflow-auto rounded-md border border-border">
          <table className="w-full text-left text-xs">
            <thead className="bg-muted">
              <tr>
                <th className="px-3 py-2">Name</th>
                <th className="px-3 py-2">Type</th>
                <th className="px-3 py-2">Null</th>
                <th className="px-3 py-2">Default</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {info.columns.map((c) => (
                <tr key={c.name} className="border-t border-border">
                  <td className="px-3 py-1.5">
                    {c.name}
                    {info.primaryKey.includes(c.name) ? <span className="ml-2 font-sans text-amber-strong">PK</span> : null}
                  </td>
                  <td className="px-3 py-1.5">{c.type}</td>
                  <td className="px-3 py-1.5">{c.nullable ? "yes" : "no"}</td>
                  <td className="px-3 py-1.5 text-muted-foreground">{c.defaultValue ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {info.indexes.length > 0 ? (
        <section>
          <h3 className="mb-2 font-semibold">Indexes</h3>
          <ul className="flex flex-col gap-1 font-mono text-xs">
            {info.indexes.map((ix) => (
              <li key={ix.name}>
                {ix.name} ({ix.columns.join(", ")}){ix.primary ? " primary" : ix.unique ? " unique" : ""}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {info.foreignKeys.length > 0 ? (
        <section>
          <h3 className="mb-2 font-semibold">References</h3>
          <ul className="flex flex-col gap-1 font-mono text-xs">
            {info.foreignKeys.map((fk) => (
              <li key={fk.name}>
                ({fk.columns.join(", ")}) →{" "}
                <Link
                  to="/databases/$id"
                  params={{ id: connection.id }}
                  search={{ tab: "browse", database: tableRef.database || undefined, schema: fk.refSchema || tableRef.schema, table: fk.refTable, view: "rows" }}
                  className="underline"
                >
                  {fk.refSchema && connection.capabilities.schemas ? `${fk.refSchema}.` : ""}
                  {fk.refTable}
                </Link>{" "}
                ({fk.refColumns.join(", ")})
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {info.ddl ? (
        <section>
          <h3 className="mb-2 font-semibold">Definition</h3>
          <pre className="max-h-80 overflow-auto rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap">{info.ddl}</pre>
        </section>
      ) : null}
    </div>
  );
}

/** Cassandra's rule, before the first filter fails: the whole partition key, then clustering columns in order. */
function WideColumnHint({ wideColumn }: { wideColumn: { partitionKey: string[]; clustering: string[] } }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2 rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
      <p className="max-w-prose">
        To filter, give the partition key with <strong>=</strong>: <code className="font-mono">{wideColumn.partitionKey.join(", ")}</code>.
        {wideColumn.clustering.length > 0 ? (
          <>
            {" "}
            Then narrow by <code className="font-mono">{wideColumn.clustering.join(", ")}</code>, in that order. Sorting works on{" "}
            <code className="font-mono">{wideColumn.clustering[0]}</code> within one partition.
          </>
        ) : null}
      </p>
      <WideColumnGuide />
    </div>
  );
}
