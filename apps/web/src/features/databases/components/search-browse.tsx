import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Pencil, Plus, Search, Table2, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { Panel } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { StatusBadge } from "@/components/ui/status-badge";
import type { StatusTone } from "@/components/ui/status-tones";
import { useSession } from "@/features/auth/auth-hooks";
import { cn } from "@/lib/cn";
import type { Connection } from "../databases-contracts";
import { databasesKeys } from "../databases-keys";
import { formatEstimate } from "../databases-format";
import { applySearchChange, previewSearchChange } from "../models-api";
import type { IndexHealth, SearchChangeRequest, SearchHit } from "../models-contracts";
import { useSearchIndex, useSearchIndices, useSearchPage } from "../models-hooks";
import { changedText, formatBytes, prettyDocument } from "../nosql-format";
import { ChangeDialog } from "./change-dialogs";
import type { DatabaseSearch } from "./database-page";
import { DocumentEditorDialog } from "./document-editor-dialog";

const HEALTH_TONE: Record<IndexHealth, StatusTone> = { green: "healthy", yellow: "attention", red: "danger", unknown: "neutral" };

/** Browse for search engines: indices on the left, the chosen one's documents or mapping on the right. */
export function SearchBrowse({ connection, search }: { connection: Connection; search: DatabaseSearch }) {
  const tree = useSearchIndices(connection.id);
  const [showHidden, setShowHidden] = useState(false);
  const indices = (tree.data?.indices ?? []).filter((i) => showHidden || !i.hidden);
  const hiddenCount = (tree.data?.indices ?? []).filter((i) => i.hidden).length;

  return (
    <div className="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
      <Panel className="flex max-h-[75vh] flex-col overflow-hidden">
        {tree.isPending ? <div className="p-4"><LoadingState label="Reading indices…" /></div> : null}
        {tree.isError ? <div className="p-4"><ErrorState message={tree.error.message} /></div> : null}
        {tree.data ? (
          <>
            <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2 text-xs">
              <span className="flex items-center gap-2">
                Cluster <StatusBadge tone={HEALTH_TONE[tree.data.clusterHealth]}>{tree.data.clusterHealth}</StatusBadge>
              </span>
              {hiddenCount > 0 ? (
                <label className="flex items-center gap-1.5 text-muted-foreground">
                  <input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} />
                  System ({hiddenCount})
                </label>
              ) : null}
            </div>
            <nav aria-label="Indices" className="flex-1 overflow-auto p-2 text-sm">
              {indices.length === 0 ? <p className="p-2 text-muted-foreground">No indices you can read.</p> : null}
              <ul>
                {indices.map((index) => {
                  const active = search.collection === index.name;
                  return (
                    <li key={index.name}>
                      <Link
                        to="/databases/$id"
                        params={{ id: connection.id }}
                        search={{ tab: "browse", collection: index.name, view: "rows" }}
                        aria-current={active ? "page" : undefined}
                        className={cn("flex items-center gap-2 rounded px-2 py-1 hover:bg-muted", active && "bg-muted font-medium")}
                      >
                        <span aria-hidden className={cn("h-2 w-2 shrink-0 rounded-full", HEALTH_DOT[index.health])} />
                        <span className="min-w-0 flex-1 truncate font-mono text-xs" title={index.aliases.length ? `Aliases: ${index.aliases.join(", ")}` : undefined}>
                          {index.name}
                        </span>
                        <span className="text-xs text-muted-foreground">{formatEstimate(index.docs)}</span>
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
        <IndexView key={search.collection} connection={connection} index={search.collection} view={search.view} />
      ) : (
        <p className="rounded-lg border border-dashed border-border px-5 py-8 text-center text-sm text-muted-foreground">Pick an index to see its documents.</p>
      )}
    </div>
  );
}

/** Health also reads as words in the badge and the tooltip; the dot only backs it up. */
const HEALTH_DOT: Record<IndexHealth, string> = {
  green: "bg-signal-strong",
  yellow: "bg-amber-strong",
  red: "bg-danger",
  unknown: "bg-muted-foreground",
};

/** A name with a wildcard or a list reads many indices: changes go to one index by its own name. */
function isPattern(index: string): boolean {
  return /[*,]/.test(index);
}

function IndexView({ connection, index, view }: { connection: Connection; index: string; view: DatabaseSearch["view"] }) {
  const info = useSearchIndex(connection.id, index);
  const tree = useSearchIndices(connection.id);
  const entry = tree.data?.indices.find((i) => i.name === index);
  const [draft, setDraft] = useState("");
  const [applied, setApplied] = useState("");
  const hits = useSearchPage(connection.id, { index, ...(applied.trim() ? { filterText: applied.trim() } : {}) }, connection.statementTimeoutMs);
  const items = hits.data?.pages.flatMap((p) => p.hits) ?? [];
  const first = hits.data?.pages[0];
  const session = useSession();
  const queryClient = useQueryClient();
  const canEdit = session.data?.role === "admin" && !connection.readOnly && !isPattern(index);
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [editing, setEditing] = useState<{ hit?: SearchHit }>();
  const [change, setChange] = useState<{ request: SearchChangeRequest; title: string; danger: boolean; actionLabel: string }>();
  const [notice, setNotice] = useState<string>();

  const toggle = (i: number) =>
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  const deleteSelected = () => {
    const documents = [...selected].map((i) => items[i]).filter((h): h is SearchHit => h !== undefined).map((h) => ({ id: h.id, version: h.version }));
    if (documents.length === 0) return;
    setChange({
      request: { index, kind: "search.delete", documents },
      title: `Delete ${documents.length} ${documents.length === 1 ? "document" : "documents"}`,
      danger: true,
      actionLabel: "Delete",
    });
  };
  const onEdited = (json: string) => {
    const hit = editing?.hit;
    setEditing(undefined);
    setChange(
      hit
        ? { request: { index, kind: "search.replace", documentId: hit.id, version: hit.version, documentJson: json }, title: "Save the document", danger: false, actionLabel: "Save" }
        : { request: { index, kind: "search.insert", documentId: "", documentJson: json }, title: "Add the document", danger: false, actionLabel: "Add" },
    );
  };
  const onSearch = (event: FormEvent) => {
    event.preventDefault();
    setApplied(draft);
    setSelected(new Set());
  };

  return (
    <Panel className="flex min-w-0 flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-mono text-sm font-semibold">{index}</h2>
          {entry ? (
            <p className="text-xs text-muted-foreground">
              {entry.docs !== null ? `${entry.docs} documents · ` : ""}
              {entry.bytes !== null ? `${formatBytes(entry.bytes)} · ` : ""}
              {entry.primaries ?? "?"} primary {entry.primaries === 1 ? "shard" : "shards"}, {entry.replicas ?? "?"} {entry.replicas === 1 ? "replica" : "replicas"}
              {entry.aliases.length > 0 ? ` · aliases: ${entry.aliases.join(", ")}` : ""}
            </p>
          ) : null}
        </div>
        <div className="flex gap-1 rounded-md border border-border p-0.5 text-sm" role="group" aria-label="Show">
          {(["rows", "structure"] as const).map((v) => (
            <Link
              key={v}
              to="/databases/$id"
              params={{ id: connection.id }}
              search={{ tab: "browse", collection: index, view: v }}
              aria-current={view === v ? "page" : undefined}
              className={cn("rounded px-3 py-1", view === v ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground")}
            >
              {v === "rows" ? "Documents" : "Mapping"}
            </Link>
          ))}
        </div>
      </div>

      {view === "structure" ? (
        <>
          {info.isPending ? <LoadingState label="Reading the mapping…" /> : null}
          {info.isError ? <InlineError>{info.error.message}</InlineError> : null}
          {info.data ? (
            <div className="grid gap-3 xl:grid-cols-2">
              <section className="flex min-w-0 flex-col gap-1">
                <h3 className="text-sm font-medium">Mapping</h3>
                <pre className="max-h-[60vh] overflow-auto rounded-md border border-border bg-muted/40 p-3 font-mono text-xs">{info.data.mapping}</pre>
              </section>
              <section className="flex min-w-0 flex-col gap-1">
                <h3 className="text-sm font-medium">Settings</h3>
                <pre className="max-h-[60vh] overflow-auto rounded-md border border-border bg-muted/40 p-3 font-mono text-xs">{info.data.settings}</pre>
              </section>
            </div>
          ) : null}
        </>
      ) : (
        <>
          <form onSubmit={onSearch} className="flex flex-wrap items-end gap-2">
            <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
              <span className="font-medium">Search</span>
              <input
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder='"blue shoes" +red -sale'
                spellCheck={false}
                className="h-8 rounded-md border border-input bg-surface px-2.5 font-mono text-xs"
              />
              {info.data && info.data.fields.length > 0 ? (
                <span className="truncate text-xs text-muted-foreground">Fields: {info.data.fields.join(", ")}</span>
              ) : null}
            </label>
            <Button size="sm" type="submit" className={info.data?.fields.length ? "mb-5" : undefined}>
              <Search aria-hidden className="h-3.5 w-3.5" />
              Search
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
          ) : isPattern(index) ? (
            <p className="text-xs text-muted-foreground">
              <Table2 aria-hidden className="mr-1 inline h-3 w-3" />
              This name reads several indices; open one index to change its documents.
            </p>
          ) : null}
          {notice ? (
            <p role="status" className="rounded-md bg-signal-soft px-3 py-2 text-sm">
              {notice}
            </p>
          ) : null}
          {hits.isPending ? <LoadingState label="Reading documents…" /> : null}
          {hits.isError ? <InlineError>{hits.error.message}</InlineError> : null}
          {first && first.total !== null ? (
            <p className="text-xs text-muted-foreground">
              {first.totalExact ? "" : "at least "}
              {first.total} matching {first.total === 1 ? "document" : "documents"}
            </p>
          ) : null}
          {hits.isSuccess && items.length === 0 ? <p className="text-sm text-muted-foreground">No documents match.</p> : null}
          {items.length > 0 ? (
            <HitCards items={items} {...(canEdit ? { editing: { selected, onToggle: toggle, onEdit: (hit: SearchHit) => setEditing({ hit }) } } : {})} />
          ) : null}
          {hits.hasNextPage ? (
            <Button size="sm" variant="outline" className="self-start" isPending={hits.isFetchingNextPage} pendingLabel="Loading…" onClick={() => void hits.fetchNextPage()}>
              Next 100
            </Button>
          ) : null}
        </>
      )}

      {editing ? (
        <DocumentEditorDialog
          title={editing.hit ? `Edit ${editing.hit.id}` : `New document in ${index}`}
          description={
            editing.hit
              ? "The whole document is replaced by what you save. If someone changed it since you opened it, the save is refused rather than overwriting their change."
              : "Elasticsearch gives the document an id. Fields it hasn't seen before are added to the mapping with a type it guesses."
          }
          label="Document (JSON)"
          initial={editing.hit ? prettyDocument(editing.hit) : "{\n  \n}"}
          onNext={onEdited}
          onCancel={() => setEditing(undefined)}
        />
      ) : null}
      {change ? (
        <ChangeDialog
          previewKey={[connection.id, change.request]}
          loadPreview={() => previewSearchChange(connection.id, change.request, connection.statementTimeoutMs)}
          apply={(confirm) => applySearchChange(connection.id, { ...change.request, ...(confirm !== undefined ? { confirm } : {}) }, connection.statementTimeoutMs)}
          title={change.title}
          actionLabel={change.actionLabel}
          danger={change.danger}
          onCancel={() => setChange(undefined)}
          onDone={(count) => {
            setChange(undefined);
            setSelected(new Set());
            setNotice(changedText(count, "document"));
            void queryClient.invalidateQueries({ queryKey: [...databasesKeys.connection(connection.id), "search-page"] });
            void queryClient.invalidateQueries({ queryKey: databasesKeys.searchIndices(connection.id) });
          }}
        />
      ) : null}
    </Panel>
  );
}

/** Search hits as JSON, newest page last. Exported for the Query tab's results. */
export function HitCards({
  items,
  editing,
}: {
  items: SearchHit[];
  /** An admin on a read-write connection: pick documents, edit one. */
  editing?: { selected: ReadonlySet<number>; onToggle: (index: number) => void; onEdit: (hit: SearchHit) => void };
}) {
  return (
    <ul className="flex max-h-[65vh] flex-col gap-2 overflow-auto">
      {items.map((hit, i) => (
        <li
          key={`${hit.index}/${hit.id}-${String(i)}`}
          className={cn("rounded-md border border-border bg-muted/40", editing?.selected.has(i) && "border-signal-strong bg-signal-soft")}
        >
          <div className="flex flex-wrap items-center gap-3 border-b border-border px-3 py-1.5 text-xs">
            {editing ? (
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={editing.selected.has(i)} onChange={() => editing.onToggle(i)} />
                Select
              </label>
            ) : null}
            <span className="font-mono text-muted-foreground">
              {hit.index}/{hit.id}
            </span>
            {hit.score !== null ? <span className="text-muted-foreground">score {hit.score.toFixed(2)}</span> : null}
            {editing ? (
              hit.truncated ? (
                <span className="ml-auto text-muted-foreground">Too large to edit here</span>
              ) : (
                <button type="button" className="ml-auto flex items-center gap-1 hover:underline" onClick={() => editing.onEdit(hit)}>
                  <Pencil aria-hidden className="h-3 w-3" />
                  Edit
                </button>
              )
            ) : null}
          </div>
          <pre className="max-h-80 overflow-auto p-3 font-mono text-xs whitespace-pre-wrap break-all">{prettyDocument(hit)}</pre>
          {hit.truncated ? <p className="border-t border-border px-3 py-1 text-xs text-muted-foreground">Cut short: this document is too large to show whole.</p> : null}
        </li>
      ))}
    </ul>
  );
}
