import { useQueries } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { TextField } from "@/components/ui/text-field";
import { formatBytes } from "@/features/files/format";
import { failureSummary, runEach } from "../bulk";
import { explorerApi } from "../explorer-api";
import type { Accounts, Entry } from "../explorer-contracts";
import { joinPath, normalizePath } from "../paths";
import { parseOctal, toOctal } from "../perms";
import { terminal } from "../terminal";
import { ActionDialog } from "./action-dialog";
import { useTarget, type Base } from "../change-context";
import { LabeledSelect, PermissionFields } from "./change-dialogs";

interface BulkProps extends Base {
  entries: Entry[];
}

/** The same value for every entry, or "" when they differ. */
function shared(entries: Entry[], pick: (e: Entry) => string): string {
  const first = entries[0] ? pick(entries[0]) : "";
  return entries.every((e) => pick(e) === first) ? first : "";
}

/**
 * Runs one change per chosen entry and reports the ones the helper refused,
 * keeping the dialog open on them; the list refreshes either way. done
 * lasts across the password dialog's retry, so nothing is changed twice.
 */
function useBulkRun(props: BulkProps) {
  const done = useRef(new Set<string>());
  return async (names: string[], change: (name: string) => Promise<unknown>) => {
    const failures = await runEach(names, done.current, change);
    props.ctx.onDone();
    if (failures.length > 0) throw new Error(failureSummary(names.length, failures));
  };
}

function NameList({ entries }: { entries: Entry[] }) {
  return (
    <ul className="max-h-32 overflow-auto rounded-md border border-border p-2 font-mono text-xs">
      {entries.map((e) => (
        <li key={e.name} className="truncate">
          {e.name}
          {e.kind === "dir" ? "/" : ""}
        </li>
      ))}
    </ul>
  );
}

/** mv -t: every chosen entry into one folder, nothing overwritten. */
export function BulkMoveDialog(props: BulkProps) {
  const { ctx, onClose, entries } = props;
  const [dest, setDest] = useState(ctx.dir);
  const t = useTarget(ctx, ctx.dir);
  const run = useBulkRun(props);
  const to = dest.trim() === "" ? "" : normalizePath(dest.trim());
  const valid = to.startsWith("/") && to !== ctx.dir;
  const paths = entries.map((e) => joinPath(ctx.dir, e.name));
  return (
    <ActionDialog
      title={`Move ${entries.length} items`}
      account={t.account}
      command={terminal.moveMany(paths, to || dest, ctx.mode === "root")}
      confirmLabel="Move"
      reauthAction="move them"
      disabled={!valid}
      onClose={onClose}
      onConfirm={() =>
        run(
          entries.map((e) => e.name),
          (name) => explorerApi.move(joinPath(ctx.dir, name), joinPath(to, name), ctx.mode),
        )
      }
    >
      <NameList entries={entries} />
      <TextField
        label="Into the folder"
        hint="Each one keeps its name. One that is already there, or protected, is left where it is and listed."
        value={dest}
        onChange={(e) => setDest(e.target.value)}
        autoFocus
        className="font-mono"
        spellCheck={false}
      />
    </ActionDialog>
  );
}

/**
 * Deletes each chosen entry as the single delete does: files backed up
 * (up to 10 MB), protected paths left out. Folders with things in them
 * need the count typed once, since their names can't each be typed here.
 */
export function BulkDeleteDialog(props: BulkProps) {
  const { ctx, onClose, entries } = props;
  const t = useTarget(ctx, ctx.dir);
  const run = useBulkRun(props);
  const previews = useQueries({
    queries: entries.map((e) => {
      const path = joinPath(ctx.dir, e.name);
      return { queryKey: ["explorer", "preview", ctx.mode, path], queryFn: ({ signal }: { signal: AbortSignal }) => explorerApi.preview(path, ctx.mode, signal), gcTime: 0 };
    }),
  });
  const pending = previews.some((p) => p.isPending);
  const rows = entries.map((e, i) => ({ entry: e, preview: previews[i]?.data }));
  const protectedRows = rows.filter((r) => r.preview?.protected);
  const allowed = rows.filter((r) => !r.preview?.protected);
  const fullFolders = allowed.filter((r) => r.preview && r.entry.kind === "dir" && !r.preview.empty);
  const tooBig = allowed.filter((r) => r.preview && r.entry.kind !== "dir" && !r.preview.backup);
  // Deleted here: not protected, and a file only when it can be backed up.
  const going = allowed.filter((r) => !tooBig.includes(r));
  const files = fullFolders.reduce((n, r) => n + (r.preview?.files ?? 0), 0);
  const bytes = fullFolders.reduce((n, r) => n + (r.preview?.bytes ?? 0), 0);
  const typed = `delete ${going.length}`;
  const paths = going.map((r) => joinPath(ctx.dir, r.entry.name));
  return (
    <ActionDialog
      title={`Delete ${entries.length} items?`}
      account={t.account}
      command={terminal.removeMany(paths, going.some((r) => r.entry.kind === "dir"), ctx.mode === "root")}
      confirmLabel={`Delete ${going.length}`}
      destructive
      reauthAction="delete them"
      protectedReason={fullFolders.length > 0 ? `${fullFolders.length === 1 ? "a folder with everything in it" : `${fullFolders.length} folders with everything in them`}, deleted for good` : undefined}
      confirmName={typed}
      disabled={pending || going.length === 0}
      onClose={onClose}
      onConfirm={() =>
        run(
          going.map((r) => r.entry.name),
          // The typed count stands for each folder's name: the helper wants it for a folder that isn't empty.
          (name) => explorerApi.remove(joinPath(ctx.dir, name), ctx.mode, fullFolders.some((r) => r.entry.name === name) ? name : ""),
        )
      }
    >
      {pending ? <p className="text-sm text-muted-foreground">Counting what they hold…</p> : null}
      {going.length > 0 ? <NameList entries={going.map((r) => r.entry)} /> : null}
      {!pending ? (
        <div className="flex flex-col gap-2 text-sm">
          {going.some((r) => r.entry.kind !== "dir") ? (
            <p>Each file is copied to Panel&apos;s backups first (sudo ls /var/lib/panel/file-backups/explorer/), in case you need it back.</p>
          ) : null}
          {fullFolders.length > 0 ? (
            <p>
              {fullFolders.map((r) => r.entry.name).join(", ")}: {files.toLocaleString()} files, {formatBytes(bytes)} in all. There is no backup of a folder.
            </p>
          ) : null}
          {tooBig.length > 0 ? (
            <p className="text-danger">Too big for a backup (over 10 MB), so left alone: {tooBig.map((r) => r.entry.name).join(", ")}. Use the terminal for those.</p>
          ) : null}
          {protectedRows.length > 0 ? (
            <p className="rounded-md border border-amber bg-amber-soft p-2">
              Protected, so not in this delete: {protectedRows.map((r) => r.entry.name).join(", ")}. Delete each one on its own if you really mean to.
            </p>
          ) : null}
        </div>
      ) : null}
    </ActionDialog>
  );
}

/** chmod on every chosen entry, with the same tick boxes as for one. */
export function BulkChmodDialog(props: BulkProps) {
  const { ctx, onClose, entries } = props;
  const t = useTarget(ctx, ctx.dir);
  const run = useBulkRun(props);
  const start = (entries[0]?.perm ?? 0o644) & 0o7777;
  const [perm, setPerm] = useState(start);
  const [octal, setOctal] = useState(toOctal(start));
  const [recursive, setRecursive] = useState(false);
  const anyFolder = entries.some((e) => e.kind === "dir");
  const paths = entries.map((e) => joinPath(ctx.dir, e.name));
  return (
    <ActionDialog
      title={`Permissions of ${entries.length} items`}
      account={t.account}
      command={terminal.chmodMany(paths, toOctal(perm), recursive, ctx.mode === "root")}
      confirmLabel="Change permissions"
      reauthAction="change permissions"
      disabled={parseOctal(octal) === undefined}
      onClose={onClose}
      onConfirm={() =>
        run(
          entries.map((e) => e.name),
          (name) => explorerApi.chmod(joinPath(ctx.dir, name), ctx.mode, perm, recursive && entries.find((e) => e.name === name)?.kind === "dir"),
        )
      }
    >
      <NameList entries={entries} />
      <PermissionFields
        perm={perm}
        octal={octal}
        owner={shared(entries, (e) => e.owner)}
        group={shared(entries, (e) => e.group)}
        onPerm={(next) => {
          setPerm(next);
          setOctal(toOctal(next));
        }}
        onOctal={setOctal}
        onParsed={setPerm}
      />
      {anyFolder ? (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={recursive} onChange={(e) => setRecursive(e.target.checked)} className="h-4 w-4" />
          Also everything inside the folders (-R)
        </label>
      ) : null}
      <p className="text-xs text-muted-foreground">A protected one is left as it is and listed: change it on its own.</p>
    </ActionDialog>
  );
}

/** chown on every chosen entry; root only, as for one. */
export function BulkChownDialog(props: BulkProps & { accounts: Accounts }) {
  const { ctx, onClose, entries, accounts } = props;
  const run = useBulkRun(props);
  const [owner, setOwner] = useState(shared(entries, (e) => e.owner) || "root");
  const [group, setGroup] = useState(shared(entries, (e) => e.group) || "root");
  const [recursive, setRecursive] = useState(false);
  const paths = entries.map((e) => joinPath(ctx.dir, e.name));
  return (
    <ActionDialog
      title={`Owner of ${entries.length} items`}
      account="root"
      command={terminal.chownMany(paths, owner, group, recursive)}
      confirmLabel="Change owner"
      reauthAction="change the owner"
      onClose={onClose}
      onConfirm={() =>
        run(
          entries.map((e) => e.name),
          (name) => explorerApi.chown(joinPath(ctx.dir, name), ctx.mode, owner, group, recursive && entries.find((e) => e.name === name)?.kind === "dir"),
        )
      }
    >
      <NameList entries={entries} />
      <LabeledSelect label="Owner" value={owner} onChange={setOwner} options={accounts.users.map((u) => ({ value: u.name, label: u.name, detail: `uid ${u.uid}` }))} />
      <LabeledSelect label="Group" value={group} onChange={setGroup} options={accounts.groups.map((g) => ({ value: g.name, label: g.name, detail: `gid ${g.gid}` }))} />
      {entries.some((e) => e.kind === "dir") ? (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={recursive} onChange={(e) => setRecursive(e.target.checked)} className="h-4 w-4" />
          Also everything inside the folders (-R)
        </label>
      ) : null}
    </ActionDialog>
  );
}
