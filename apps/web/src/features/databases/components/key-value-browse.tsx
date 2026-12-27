import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Clock, KeyRound, Pencil, Plus, Search, TextCursorInput, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { useSession } from "@/features/auth/auth-hooks";
import { cn } from "@/lib/cn";
import { applyKvChange, previewKvChange } from "../databases-api";
import type { Cell, Connection, KeyChangeRequest, KvEntry, KvValue } from "../databases-contracts";
import { databasesKeys } from "../databases-keys";
import { useKvDatabases, useKvKeys, useKvValue } from "../databases-hooks";
import { canEditText, changedText, formatBytes, formatTtl, kvDatabaseNumber, refFromName, ttlFromDraft } from "../nosql-format";
import { ChangeDialog } from "./change-dialogs";
import { ChangeFormDialog, type FormField } from "./change-form-dialog";
import type { DatabaseSearch } from "./database-page";
import { ResultsGrid } from "./results-grid";

/** A change ready to preview: the request, and what the dialog says. */
interface PendingKeyChange {
  request: KeyChangeRequest;
  title: string;
  actionLabel?: string;
  danger?: boolean;
  /** After it is saved: where the page goes (a renamed or deleted key). */
  after?: () => void;
}

/** A form to fill first, then the change it makes. */
interface PendingForm {
  title: string;
  description?: string;
  fields: FormField[];
  problem?: (values: Record<string, string>) => string | undefined;
  toChange: (values: Record<string, string>) => PendingKeyChange;
}

/** Who may change keys here: an admin, on a read-write connection. */
function useCanEdit(connection: Connection): boolean {
  const session = useSession();
  return session.data?.role === "admin" && !connection.readOnly;
}

/**
 * The form, then the preview, then the change, for key-value stores. The
 * same steps as rows: nothing runs before the admin has seen the command.
 */
function KeyChangeFlow({
  connection,
  form,
  change,
  setForm,
  setChange,
  onSaved,
}: {
  connection: Connection;
  form: PendingForm | undefined;
  change: PendingKeyChange | undefined;
  setForm: (form: PendingForm | undefined) => void;
  setChange: (change: PendingKeyChange | undefined) => void;
  onSaved: (count: number) => void;
}) {
  const queryClient = useQueryClient();
  return (
    <>
      {form ? (
        <ChangeFormDialog
          title={form.title}
          {...(form.description ? { description: form.description } : {})}
          fields={form.fields}
          {...(form.problem ? { problem: form.problem } : {})}
          onCancel={() => setForm(undefined)}
          onNext={(values) => {
            setForm(undefined);
            setChange(form.toChange(values));
          }}
        />
      ) : null}
      {change ? (
        <ChangeDialog
          previewKey={[connection.id, change.request]}
          loadPreview={() => previewKvChange(connection.id, change.request, connection.statementTimeoutMs)}
          apply={(confirm) => applyKvChange(connection.id, { ...change.request, ...(confirm !== undefined ? { confirm } : {}) }, connection.statementTimeoutMs)}
          title={change.title}
          {...(change.actionLabel ? { actionLabel: change.actionLabel } : {})}
          danger={change.danger ?? false}
          onCancel={() => setChange(undefined)}
          onDone={(count) => {
            const after = change.after;
            setChange(undefined);
            void queryClient.invalidateQueries({ queryKey: [...databasesKeys.connection(connection.id), "kv-value"] });
            void queryClient.invalidateQueries({ queryKey: [...databasesKeys.connection(connection.id), "kv-keys"] });
            void queryClient.invalidateQueries({ queryKey: databasesKeys.kvDatabases(connection.id) });
            onSaved(count);
            after?.();
          }}
        />
      ) : null}
    </>
  );
}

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
  const canEdit = useCanEdit(connection);
  const memcached = connection.engine === "memcached";
  const [form, setForm] = useState<PendingForm>();
  const [change, setChange] = useState<PendingKeyChange>();
  const [notice, setNotice] = useState<string>();

  const newKey = () =>
    setForm({
      title: "New key",
      description: memcached ? "A text value, stored with set." : "A text (string) key. Hashes, lists and sets start with their first item from the console.",
      fields: [
        { name: "name", label: "Key", kind: "text", hint: "Such as user:42 or cache:home" },
        { name: "value", label: "Value", kind: "textarea" },
        { name: "ttl", label: "Expiry", kind: "ttl" },
      ],
      problem: (v) => ((v.name ?? "") === "" ? "Name the key." : undefined),
      toChange: (v) => {
        const ref = refFromName(v.name ?? "");
        return {
          request: { database, kind: "key.set", ref, cellValue: v.value ?? "", ttl: ttlFromDraft(v.ttl ?? "none") ?? "none" },
          title: `New key ${v.name ?? ""}`,
          after: () =>
            void navigate({ to: "/databases/$id", params: { id: connection.id }, search: { tab: "browse", database: search.database, key: ref, view: "rows" } }),
        };
      },
    });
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
          {canEdit ? (
            <Button size="sm" variant="outline" onClick={newKey}>
              <Plus aria-hidden className="h-3.5 w-3.5" />
              New key
            </Button>
          ) : null}
          {notice ? (
            <p role="status" className="text-xs text-muted-foreground">
              {notice}
            </p>
          ) : null}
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
        <KeyValueView key={`${database}:${search.key}`} connection={connection} database={database} keyRef={search.key} search={search} />
      ) : (
        <p className="rounded-lg border border-dashed border-border px-5 py-8 text-center text-sm text-muted-foreground">Pick a key to see its value.</p>
      )}
      <KeyChangeFlow
        connection={connection}
        form={form}
        change={change}
        setForm={setForm}
        setChange={setChange}
        onSaved={(count) => setNotice(changedText(count, "key"))}
      />
    </div>
  );
}

function KeyValueView({ connection, database, keyRef, search }: { connection: Connection; database: number; keyRef: string; search: DatabaseSearch }) {
  const value = useKvValue(connection.id, database, keyRef);
  const navigate = useNavigate();
  const canEdit = useCanEdit(connection);
  const [form, setForm] = useState<PendingForm>();
  const [change, setChange] = useState<PendingKeyChange>();
  const [notice, setNotice] = useState<string>();
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  if (value.isPending) return <LoadingState label="Reading the value…" />;
  if (value.isError) return <ErrorState message={value.error.message} />;
  const first = value.data.pages[0];
  if (!first) return null;
  const entries = value.data.pages.flatMap((p) => p.entries ?? []);
  const redis = connection.engine !== "memcached";
  const ref = first.ref;
  const toList = () => void navigate({ to: "/databases/$id", params: { id: connection.id }, search: { tab: "browse", database: search.database, view: "rows" } });
  const editable = canEdit && first.type !== "none";

  const editValue = () =>
    setForm({
      title: `Edit ${first.name}`,
      fields: [
        { name: "value", label: "Value", kind: "textarea", initial: first.text ?? "" },
        redis
          ? { name: "ttl", label: "Expiry", kind: "ttl", allowKeep: true }
          : { name: "ttl", label: "Expiry", kind: "ttl", hint: "Memcached can't keep the old expiry: choose one again." },
      ],
      toChange: (v) => ({
        request: { database, kind: "key.set", ref, cellValue: v.value ?? "", ttl: ttlFromDraft(v.ttl ?? "keep") ?? "keep" },
        title: `Save ${first.name}`,
      }),
    });
  const editExpiry = () =>
    setForm({
      title: `Expiry of ${first.name}`,
      fields: [{ name: "ttl", label: "Expiry", kind: "ttl", ...(first.ttlMs !== null ? { initial: String(Math.ceil(first.ttlMs / 1000)) } : {}) }],
      toChange: (v) => {
        const ttl = ttlFromDraft(v.ttl ?? "none");
        return { request: { database, kind: "key.expire", ref, ttl: ttl === "keep" || ttl === undefined ? "none" : ttl }, title: `Expiry of ${first.name}` };
      },
    });
  const rename = () =>
    setForm({
      title: `Rename ${first.name}`,
      description: "Refused if a key with the new name already exists, so nothing is overwritten.",
      fields: [{ name: "name", label: "New name", kind: "text", initial: first.name }],
      problem: (v) => ((v.name ?? "") === "" || v.name === first.name ? "Type a different name." : undefined),
      toChange: (v) => {
        const newRef = refFromName(v.name ?? "");
        return {
          request: { database, kind: "key.rename", ref, newRef },
          title: `Rename ${first.name}`,
          after: () =>
            void navigate({ to: "/databases/$id", params: { id: connection.id }, search: { tab: "browse", database: search.database, key: newRef, view: "rows" } }),
        };
      },
    });
  const remove = () =>
    setChange({ request: { database, kind: "key.delete", refs: [ref] }, title: `Delete ${first.name}`, actionLabel: "Delete", danger: true, after: toList });

  const items = itemActions(first.type, database, ref, setForm);
  const selectable = editable && items.removeSelected !== undefined;
  const selectedEntries = [...selected].map((i) => entries[i]).filter((e): e is KvEntry => e !== undefined && !e.binary);
  const binaryItems = entries.filter((e) => e.binary).length;

  return (
    <Panel className="flex min-w-0 flex-col gap-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="font-mono text-sm font-semibold break-all">{first.name}</h2>
          <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>Type: {first.type}</span>
            <span>Expires: {formatTtl(first.ttlMs)}</span>
            {first.length !== null ? <span>{lengthLabel(first)}</span> : null}
            {first.memoryBytes !== null ? <span>Memory: {formatBytes(first.memoryBytes)}</span> : null}
          </p>
        </div>
        {editable ? (
          <div className="flex flex-wrap gap-1.5">
            {canEditText(first) ? (
              <Button size="sm" variant="outline" onClick={editValue}>
                <Pencil aria-hidden className="h-3.5 w-3.5" />
                Edit value
              </Button>
            ) : null}
            {redis ? (
              <>
                <Button size="sm" variant="outline" onClick={editExpiry}>
                  <Clock aria-hidden className="h-3.5 w-3.5" />
                  Expiry
                </Button>
                <Button size="sm" variant="outline" onClick={rename}>
                  <TextCursorInput aria-hidden className="h-3.5 w-3.5" />
                  Rename
                </Button>
              </>
            ) : null}
            <Button size="sm" variant="danger" onClick={remove}>
              <Trash2 aria-hidden className="h-3.5 w-3.5" />
              Delete
            </Button>
          </div>
        ) : null}
      </div>
      {notice ? (
        <p role="status" className="rounded-md bg-signal-soft px-3 py-2 text-sm">
          {notice}
        </p>
      ) : null}
      {first.type === "none" ? <p className="text-sm text-muted-foreground">This key no longer exists: it expired or was deleted.</p> : null}
      {first.text !== null ? <TextValue value={first} /> : null}
      {editable && first.type === "string" && !canEditText(first) ? (
        <p className="text-xs text-muted-foreground">This value isn&apos;t shown whole as text, so it can&apos;t be edited here. Use the console.</p>
      ) : null}
      {editable && (items.add.length > 0 || selectable) ? (
        <div className="flex flex-wrap gap-1.5">
          {items.add.map((action) => (
            <Button key={action.label} size="sm" variant="outline" onClick={action.run}>
              <Plus aria-hidden className="h-3.5 w-3.5" />
              {action.label}
            </Button>
          ))}
          {selectable && selectedEntries.length > 0 ? (
            <Button
              size="sm"
              variant="danger"
              onClick={() => {
                const pending = items.removeSelected?.(selectedEntries);
                if (pending) setChange({ ...pending, after: () => setSelected(new Set()) });
              }}
            >
              <Trash2 aria-hidden className="h-3.5 w-3.5" />
              Remove {selectedEntries.length}
            </Button>
          ) : null}
          {items.editHint ? <span className="self-center text-xs text-muted-foreground">{items.editHint}</span> : null}
        </div>
      ) : null}
      {editable && binaryItems > 0 ? (
        <p className="text-xs text-muted-foreground">
          {binaryItems} {binaryItems === 1 ? "item isn't" : "items aren't"} text, so {binaryItems === 1 ? "it" : "they"} can&apos;t be changed here.
        </p>
      ) : null}
      {first.entries !== null ? (
        <EntriesTable
          type={first.type}
          entries={entries}
          {...(selectable
            ? {
                selection: {
                  selected,
                  onToggle: (row: number) =>
                    setSelected((previous) => {
                      const next = new Set(previous);
                      if (next.has(row)) next.delete(row);
                      else next.add(row);
                      return next;
                    }),
                  onToggleAll: () => setSelected((previous) => (previous.size === entries.length ? new Set() : new Set(entries.map((_, i) => i)))),
                },
              }
            : {})}
          {...(editable && items.editEntry
            ? {
                onEditCell: (row: number) => {
                  const entry = entries[row];
                  if (entry && !entry.binary) items.editEntry?.(entry);
                },
              }
            : {})}
        />
      ) : null}
      {value.hasNextPage ? (
        <Button size="sm" variant="outline" className="self-start" isPending={value.isFetchingNextPage} pendingLabel="Loading…" onClick={() => void value.fetchNextPage()}>
          Load more
        </Button>
      ) : null}
      <KeyChangeFlow
        connection={connection}
        form={form}
        change={change}
        setForm={setForm}
        setChange={setChange}
        onSaved={(count) => setNotice(changedText(count, "key"))}
      />
    </Panel>
  );
}

/** What can be done to a collection's items: add, edit one (double-click), remove the selected. */
function itemActions(
  type: string,
  database: number,
  ref: string,
  setForm: (form: PendingForm) => void,
): {
  add: { label: string; run: () => void }[];
  editEntry?: (entry: KvEntry) => void;
  removeSelected?: (picked: KvEntry[]) => Omit<PendingKeyChange, "after">;
  editHint?: string;
} {
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  switch (type) {
    case "hash": {
      const setField = (field?: string, current?: string) =>
        setForm({
          title: field === undefined ? "Add a field" : `Edit ${field}`,
          fields: [
            ...(field === undefined ? [{ name: "field", label: "Field", kind: "text" as const }] : []),
            { name: "value", label: "Value", kind: "textarea", initial: current ?? "" },
          ],
          problem: (v) => (field === undefined && (v.field ?? "") === "" ? "Name the field." : undefined),
          toChange: (v) => {
            const name = field ?? v.field ?? "";
            return { request: { database, kind: "key.hashSet", ref, field: name, cellValue: v.value ?? "" }, title: `Set ${name}` };
          },
        });
      return {
        add: [{ label: "Add field", run: () => setField() }],
        editEntry: (entry) => setField(entry.field ?? "", entry.value),
        removeSelected: (picked) => ({
          request: { database, kind: "key.hashDelete", ref, fields: picked.map((e) => e.field ?? "") },
          title: `Remove ${plural(picked.length, "field")}`,
          actionLabel: "Remove",
          danger: true,
        }),
        editHint: "Double-click a field to edit its value.",
      };
    }
    case "list": {
      const push = (end: "head" | "tail") =>
        setForm({
          title: end === "head" ? "Add to the start" : "Add to the end",
          fields: [{ name: "value", label: "Item", kind: "textarea" }],
          toChange: (v) => ({ request: { database, kind: "key.listPush", ref, cellValue: v.value ?? "", end }, title: "Add an item" }),
        });
      return {
        add: [
          { label: "Add to start", run: () => push("head") },
          { label: "Add to end", run: () => push("tail") },
        ],
        editEntry: (entry) => {
          const index = Number(entry.field);
          setForm({
            title: `Edit item ${index}`,
            fields: [{ name: "value", label: "Item", kind: "textarea", initial: entry.value }],
            toChange: (v) => ({ request: { database, kind: "key.listSet", ref, index, cellValue: v.value ?? "" }, title: `Set item ${index}` }),
          });
        },
        editHint: "Double-click an item to edit it. Removing list items is a console job (LREM, LTRIM).",
      };
    }
    case "set":
      return {
        add: [
          {
            label: "Add member",
            run: () =>
              setForm({
                title: "Add a member",
                fields: [{ name: "member", label: "Member", kind: "textarea" }],
                toChange: (v) => ({ request: { database, kind: "key.setAdd", ref, cellValues: [v.member ?? ""] }, title: "Add a member" }),
              }),
          },
        ],
        removeSelected: (picked) => ({
          request: { database, kind: "key.setRemove", ref, cellValues: picked.map((e) => e.value) },
          title: `Remove ${plural(picked.length, "member")}`,
          actionLabel: "Remove",
          danger: true,
        }),
      };
    case "zset": {
      const scoreForm = (member?: string, score?: string) =>
        setForm({
          title: member === undefined ? "Add a member" : `Score of ${member}`,
          fields: [
            ...(member === undefined ? [{ name: "member", label: "Member", kind: "textarea" as const }] : []),
            { name: "score", label: "Score", kind: "number", initial: score ?? "0" },
          ],
          problem: (v) => (Number.isFinite(Number(v.score)) && (v.score ?? "").trim() !== "" ? undefined : "The score is a number."),
          toChange: (v) => ({
            request: { database, kind: "key.zsetAdd", ref, cellValue: member ?? v.member ?? "", score: Number(v.score) },
            title: member === undefined ? "Add a member" : `Score of ${member}`,
          }),
        });
      return {
        add: [{ label: "Add member", run: () => scoreForm() }],
        editEntry: (entry) => scoreForm(entry.value, entry.score ?? "0"),
        removeSelected: (picked) => ({
          request: { database, kind: "key.zsetRemove", ref, cellValues: picked.map((e) => e.value) },
          title: `Remove ${plural(picked.length, "member")}`,
          actionLabel: "Remove",
          danger: true,
        }),
        editHint: "Double-click a member to change its score.",
      };
    }
    default:
      return { add: [] };
  }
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
function EntriesTable({
  type,
  entries,
  selection,
  onEditCell,
}: {
  type: string;
  entries: KvEntry[];
  selection?: { selected: ReadonlySet<number>; onToggle: (row: number) => void; onToggleAll: () => void };
  onEditCell?: (row: number, column: number) => void;
}) {
  const { columns, rows } = entryGrid(type, entries);
  if (entries.length === 0) return <p className="text-sm text-muted-foreground">Empty.</p>;
  return (
    <ResultsGrid columns={columns} rows={rows} truncated={[]} {...(selection ? { selection } : {})} {...(onEditCell ? { onEditCell } : {})} />
  );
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
