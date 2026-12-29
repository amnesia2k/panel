import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronDown, ChevronRight, FileJson, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { Panel } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { useSession } from "@/features/auth/auth-hooks";
import { cn } from "@/lib/cn";
import { applyDocChange, previewDocChange, type DocFindRequest } from "../databases-api";
import type { Connection, DocChangeRequest, DocItem } from "../databases-contracts";
import { databasesKeys } from "../databases-keys";
import { formatEstimate } from "../databases-format";
import { useDocCollection, useDocTree, useDocuments } from "../databases-hooks";
import { changedText, documentCell, documentColumns, documentPreview, jsonProblem, parseDocument, prettyDocument } from "../nosql-format";
import { ChangeDialog } from "./change-dialogs";
import { DocumentEditorDialog } from "./document-editor-dialog";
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
  const session = useSession();
  const queryClient = useQueryClient();
  const couch = connection.engine === "couchdb";
  // Views and time-series collections aren't changed document by document.
  const canEdit = session.data?.role === "admin" && !connection.readOnly && info.data?.kind === "collection";
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [editing, setEditing] = useState<{ doc?: DocItem }>();
  const [change, setChange] = useState<{ request: DocChangeRequest; title: string; danger: boolean; actionLabel: string }>();
  const [notice, setNotice] = useState<string>();
  const target = { ...(database ? { database } : {}), collection };
  const toggle = (index: number) =>
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  const deleteSelected = () => {
    const ids = [...selected].map((i) => items[i]?.id).filter((id): id is string => id !== undefined);
    if (ids.length === 0) return;
    setChange({
      request: { ...target, kind: "document.delete", documentIds: ids },
      title: `Delete ${ids.length} ${ids.length === 1 ? "document" : "documents"}`,
      danger: true,
      actionLabel: "Delete",
    });
  };
  const onEdited = (json: string) => {
    const doc = editing?.doc;
    setEditing(undefined);
    setChange(
      doc
        ? { request: { ...target, kind: "document.replace", documentId: doc.id, documentJson: json }, title: "Save the document", danger: false, actionLabel: "Save" }
        : { request: { ...target, kind: "document.insert", documentJson: json }, title: "Insert the document", danger: false, actionLabel: "Insert" },
    );
  };
  const problems = {
    filter: jsonProblem(draft.filter, "object"),
    sort: jsonProblem(draft.sort, "object"),
    projection: jsonProblem(draft.projection, "object"),
  };
  const invalid = Boolean(problems.filter ?? problems.sort ?? problems.projection);

  const onApply = (event: FormEvent) => {
    event.preventDefault();
    if (!invalid) {
      setApplied(draft);
      setSelected(new Set());
    }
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
      {canEdit ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => setEditing({})}>
            <Plus aria-hidden className="h-3.5 w-3.5" />
            New document
          </Button>
          {selected.size > 0 ? (
            <Button size="sm" variant="danger" onClick={deleteSelected}>
              <Trash2 aria-hidden className="h-3.5 w-3.5" />
              Delete {selected.size}
            </Button>
          ) : null}
          <span className="text-xs text-muted-foreground">Tick documents to delete them; Edit opens one as JSON.</span>
        </div>
      ) : null}
      {notice ? (
        <p role="status" className="rounded-md bg-signal-soft px-3 py-2 text-sm">
          {notice}
        </p>
      ) : null}
      {documents.isPending ? <LoadingState label="Reading documents…" /> : null}
      {documents.isError ? <InlineError>{documents.error.message}</InlineError> : null}
      {documents.isSuccess && items.length === 0 ? <p className="text-sm text-muted-foreground">No documents match.</p> : null}
      {items.length > 0 ? (
        layout === "json" ? (
          <DocumentCards items={items} {...(canEdit ? { editing: { selected, onToggle: toggle, onEdit: (doc: DocItem) => setEditing({ doc }) } } : {})} />
        ) : (
          <DocumentTable
            items={items}
            {...(canEdit
              ? {
                  selection: {
                    selected,
                    onToggle: toggle,
                    onToggleAll: () => setSelected((previous) => (previous.size === items.length ? new Set() : new Set(items.map((_, i) => i)))),
                  },
                }
              : {})}
          />
        )
      ) : null}
      {documents.hasNextPage ? (
        <Button size="sm" variant="outline" className="self-start" isPending={documents.isFetchingNextPage} pendingLabel="Loading…" onClick={() => void documents.fetchNextPage()}>
          Next 100
        </Button>
      ) : null}
      {editing ? (
        <DocumentEditorDialog
          title={editing.doc ? "Edit the document" : `New document in ${collection}`}
          description={
            couch
              ? editing.doc
                ? "The whole document is replaced by what you save. Keep its _id and _rev: CouchDB refuses the save if someone changed the document since you opened it."
                : "Leave out _id and CouchDB makes one. Leave out _rev: CouchDB gives the new document its first one."
              : editing.doc
                ? "The whole document is replaced by what you save; its _id stays the same. Plain whole numbers are saved as 32-bit integers: write {\"$numberLong\": \"…\"} for one that must stay 64-bit."
                : "Leave out _id and MongoDB makes one. Dates and ids are written as {\"$date\": \"…\"} and {\"$oid\": \"…\"}."
          }
          {...(couch ? { label: "Document (JSON)" } : {})}
          initial={editing.doc ? prettyDocument(editing.doc) : "{\n  \n}"}
          onNext={onEdited}
          onCancel={() => setEditing(undefined)}
        />
      ) : null}
      {change ? (
        <ChangeDialog
          previewKey={[connection.id, change.request]}
          loadPreview={() => previewDocChange(connection.id, change.request, connection.statementTimeoutMs)}
          apply={(confirm) => applyDocChange(connection.id, { ...change.request, ...(confirm !== undefined ? { confirm } : {}) }, connection.statementTimeoutMs)}
          title={change.title}
          actionLabel={change.actionLabel}
          danger={change.danger}
          onCancel={() => setChange(undefined)}
          onDone={(count) => {
            setChange(undefined);
            setSelected(new Set());
            setNotice(changedText(count, "document"));
            void queryClient.invalidateQueries({ queryKey: [...databasesKeys.connection(connection.id), "doc-find"] });
            void queryClient.invalidateQueries({ queryKey: databasesKeys.docCollection(connection.id, database, collection) });
          }}
        />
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

function DocumentCards({
  items,
  editing,
}: {
  items: DocItem[];
  /** An admin on a read-write connection: pick documents, edit one. */
  editing?: { selected: ReadonlySet<number>; onToggle: (index: number) => void; onEdit: (doc: DocItem) => void };
}) {
  // Opened one by one: "Show more" on one document leaves the others short.
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggleOpen = (key: string) =>
    setOpen((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  return (
    <ul className="flex max-h-[65vh] flex-col gap-2 overflow-auto">
      {items.map((doc, i) => (
        <li
          key={`${doc.id}-${String(i)}`}
          className={cn("rounded-md border border-border bg-muted/40", editing?.selected.has(i) && "border-signal-strong bg-signal-soft")}
        >
          {editing ? (
            <div className="flex items-center gap-3 border-b border-border px-3 py-1.5 text-xs">
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={editing.selected.has(i)} onChange={() => editing.onToggle(i)} />
                Select
              </label>
              {doc.truncated ? (
                <span className="text-muted-foreground">Too large to edit here</span>
              ) : (
                <button type="button" className="flex items-center gap-1 hover:underline" onClick={() => editing.onEdit(doc)}>
                  <Pencil aria-hidden className="h-3 w-3" />
                  Edit
                </button>
              )}
            </div>
          ) : null}
          <DocumentBody doc={doc} open={open.has(`${doc.id}-${String(i)}`)} onToggle={() => toggleOpen(`${doc.id}-${String(i)}`)} />
          {doc.truncated ? <p className="border-t border-border px-3 py-1 text-xs text-muted-foreground">Cut short: this document is too large to show whole.</p> : null}
        </li>
      ))}
    </ul>
  );
}

/** A document's first fields, or all of it once opened. */
function DocumentBody({ doc, open, onToggle }: { doc: DocItem; open: boolean; onToggle: () => void }) {
  const preview = useMemo(() => documentPreview(doc), [doc]);
  const whole = !preview || open;
  return (
    <div className="p-3">
      {whole ? (
        <pre className="overflow-auto font-mono text-xs whitespace-pre-wrap break-all">{prettyDocument(doc)}</pre>
      ) : (
        <dl className="font-mono text-xs">
          {preview.lines.map((line) => (
            <div key={line.key} className="flex gap-2">
              <dt className="shrink-0 text-muted-foreground">{line.key}:</dt>
              <dd className="min-w-0 truncate">{line.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {preview && (open || preview.hidden > 0 || preview.lines.some((l) => l.value.endsWith("…"))) ? (
        <button type="button" aria-expanded={open} onClick={onToggle} className="mt-2 flex items-center gap-1 text-xs text-signal-strong hover:underline">
          {open ? <ChevronDown aria-hidden className="h-3 w-3" /> : <ChevronRight aria-hidden className="h-3 w-3" />}
          {open ? "Show less" : preview.hidden > 0 ? `Show ${String(preview.hidden)} more ${preview.hidden === 1 ? "field" : "fields"}` : "Show it whole"}
        </button>
      ) : null}
    </div>
  );
}

function DocumentTable({
  items,
  selection,
}: {
  items: DocItem[];
  selection?: { selected: ReadonlySet<number>; onToggle: (row: number) => void; onToggleAll: () => void };
}) {
  const { columns, rows } = useMemo(() => {
    const cols = documentColumns(items);
    const rows = items.map((doc) => {
      const parsed = parseDocument(doc);
      return cols.map((c) => documentCell(parsed, c));
    });
    return { columns: cols, rows };
  }, [items]);
  return <ResultsGrid columns={columns} rows={rows} truncated={[]} {...(selection ? { selection } : {})} />;
}
