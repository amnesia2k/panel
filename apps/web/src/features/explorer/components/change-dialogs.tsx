import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Select, type SelectOption } from "@/components/ui/select";
import { TextField } from "@/components/ui/text-field";
import { formatBytes } from "@/features/files/format";
import { explorerApi } from "../explorer-api";
import { useTarget, type Base, type ChangeContext } from "../change-context";
import type { Accounts, Change, Entry } from "../explorer-contracts";
import { baseName, joinPath, parentOf } from "../paths";
import { bitFor, formatPerm, isWorldWritable, parseOctal, toggleBit, toOctal, WHAT, WHO } from "../perms";
import { terminal } from "../terminal";
import { ActionDialog } from "./action-dialog";

/** A Select with its label above, like TextField. */
export function LabeledSelect({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: SelectOption[] }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <Select id={id} value={value} onChange={onChange} options={options} mono />
    </div>
  );
}

function afterChange(ctx: ChangeContext, change: Change): void {
  if (change.jobId) ctx.onJob(change.jobId);
  ctx.onDone();
}

/** A name for something new here, refused when it would climb out (a/../b). */
function cleanName(name: string): string | undefined {
  const n = name.trim();
  if (n === "" || n === "." || n === ".." || n.includes("/") || n.includes("\0")) return undefined;
  return n;
}

export function NewDialog({ ctx, onClose, kind }: Base & { kind: "file" | "dir" }) {
  const [name, setName] = useState("");
  const t = useTarget(ctx, ctx.dir);
  const clean = cleanName(name);
  const target = clean ? joinPath(ctx.dir, clean) : `${ctx.dir}/…`;
  const sudo = ctx.mode === "root";
  return (
    <ActionDialog
      title={kind === "dir" ? "New folder" : "New file"}
      account={t.account}
      command={kind === "dir" ? terminal.makeDir(target, sudo) : terminal.makeFile(target, sudo)}
      confirmLabel="Create"
      reauthAction="create it"
      confirmName={clean}
      disabled={!clean}
      onClose={onClose}
      onConfirm={async (confirm) => afterChange(ctx, await explorerApi.make(target, ctx.mode, kind, confirm))}
    >
      <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} autoFocus autoComplete="off" spellCheck={false} />
    </ActionDialog>
  );
}

/** Rename and move are one thing in Linux (mv); copy is cp -a. */
export function MoveDialog({ ctx, onClose, from, copy }: Base & { from: string; copy: boolean }) {
  const [to, setTo] = useState(from);
  const t = useTarget(ctx, from);
  const valid = to.startsWith("/") && to !== from;
  const sudo = ctx.mode === "root";
  return (
    <ActionDialog
      title={copy ? `Copy ${baseName(from)}` : `Rename or move ${baseName(from)}`}
      account={t.account}
      command={copy ? terminal.copy(from, to, sudo) : terminal.move(from, to, sudo)}
      confirmLabel={copy ? "Copy" : "Move"}
      reauthAction={copy ? "copy it" : "move it"}
      protectedReason={t.protectedReason}
      confirmName={baseName(from)}
      disabled={!valid}
      onClose={onClose}
      onConfirm={async (confirm) => afterChange(ctx, await (copy ? explorerApi.copy : explorerApi.move)(from, to, ctx.mode, confirm))}
    >
      <TextField
        label="New path"
        hint={copy ? "Copies keep their permissions and times. Nothing is overwritten: a name already there stops it." : "Change the last part to rename; change the folder to move. Nothing already there is overwritten."}
        value={to}
        onChange={(e) => setTo(e.target.value)}
        autoFocus
        className="font-mono"
        spellCheck={false}
      />
    </ActionDialog>
  );
}

export function DeleteDialog({ ctx, onClose, entry }: Base & { entry: Entry }) {
  const path = joinPath(ctx.dir, entry.name);
  const folder = entry.kind === "dir";
  const t = useTarget(ctx, path);
  const preview = useQuery({ queryKey: ["explorer", "preview", ctx.mode, path], queryFn: ({ signal }) => explorerApi.preview(path, ctx.mode, signal), gcTime: 0 });
  const p = preview.data;
  const nonEmpty = folder && p !== undefined && !p.empty;
  return (
    <ActionDialog
      title={`Delete ${entry.name}?`}
      account={t.account}
      command={terminal.remove(path, folder, ctx.mode === "root")}
      confirmLabel="Delete"
      destructive
      reauthAction="delete it"
      // A folder with things in it needs its name typed, like a protected path.
      protectedReason={t.protectedReason || (nonEmpty ? "a folder with everything in it" : undefined)}
      confirmName={entry.name}
      disabled={preview.isPending}
      onClose={onClose}
      onConfirm={async (confirm) => afterChange(ctx, await explorerApi.remove(path, ctx.mode, confirm))}
    >
      {preview.isPending ? <p className="text-sm text-muted-foreground">Counting what it holds…</p> : null}
      {preview.isError ? <p className="text-sm text-danger">{preview.error.message}</p> : null}
      {p ? (
        <div className="flex flex-col gap-2 text-sm">
          {folder ? (
            <p>
              {p.empty
                ? "The folder is empty."
                : `${p.files.toLocaleString()} files and ${p.folders.toLocaleString()} folders, ${formatBytes(p.bytes)}${p.truncated ? " (at least: it was too big to count in full)" : ""}. They are deleted for good: there is no backup of a folder.`}
            </p>
          ) : (
            <p>{p.backup ? "A copy is kept in Panel's backups (sudo ls /var/lib/panel/file-backups/explorer/), in case you need it back." : "It is too big for a backup (over 10 MB), so it can't be deleted from here; use the terminal."}</p>
          )}
          {p.largest.length > 0 ? (
            <ul className="font-mono text-xs text-muted-foreground">
              {p.largest.map((l) => (
                <li key={l.path} className="break-all">
                  {formatBytes(l.size)} {l.path}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </ActionDialog>
  );
}

export function ChmodDialog({ ctx, onClose, entry }: Base & { entry: Entry }) {
  const path = joinPath(ctx.dir, entry.name);
  const [perm, setPerm] = useState(entry.perm & 0o7777);
  const t = useTarget(ctx, path);
  const [octal, setOctal] = useState(toOctal(entry.perm));
  const [recursive, setRecursive] = useState(false);
  const folder = entry.kind === "dir";
  const count = useQuery({
    queryKey: ["explorer", "preview", ctx.mode, path],
    queryFn: ({ signal }) => explorerApi.preview(path, ctx.mode, signal),
    enabled: folder && recursive,
    gcTime: 0,
  });
  const setBoth = (next: number) => {
    setPerm(next);
    setOctal(toOctal(next));
  };
  return (
    <ActionDialog
      title={`Permissions of ${entry.name}`}
      account={t.account}
      command={terminal.chmod(path, toOctal(perm), recursive, ctx.mode === "root")}
      confirmLabel="Change permissions"
      reauthAction="change permissions"
      protectedReason={t.protectedReason}
      confirmName={entry.name}
      disabled={parseOctal(octal) === undefined}
      onClose={onClose}
      onConfirm={async (confirm) => afterChange(ctx, await explorerApi.chmod(path, ctx.mode, perm, recursive, confirm))}
    >
      <PermissionFields perm={perm} octal={octal} owner={entry.owner} group={entry.group} onPerm={setBoth} onOctal={setOctal} onParsed={setPerm} />
      {folder ? (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={recursive} onChange={(e) => setRecursive(e.target.checked)} className="h-4 w-4" />
          Also everything inside (-R)
          {recursive && count.data ? ` : ${(count.data.files + count.data.folders).toLocaleString()} entries${count.data.truncated ? " or more" : ""}` : ""}
        </label>
      ) : null}
    </ActionDialog>
  );
}

interface PermissionFieldsProps {
  perm: number;
  octal: string;
  /** Shown beside Owner and Group; empty when several entries differ. */
  owner: string;
  group: string;
  /** A tick box changed: both forms follow. */
  onPerm: (perm: number) => void;
  /** The number as typed, even half-typed. */
  onOctal: (octal: string) => void;
  /** The typed number once it parses. */
  onParsed: (perm: number) => void;
}

/** The chmod tick boxes and octal number, kept in sync, with the 777 warning. */
export function PermissionFields({ perm, octal, owner, group, onPerm, onOctal, onParsed }: PermissionFieldsProps) {
  const label = (who: (typeof WHO)[number]) => {
    if (who === "owner") return owner ? `Owner (${owner})` : "Owner";
    if (who === "group") return group ? `Group (${group})` : "Group";
    return "Everyone else";
  };
  return (
    <>
      <table className="text-sm">
        <thead>
          <tr className="text-left text-xs text-muted-foreground">
            <th className="pr-4 font-normal" />
            {WHAT.map((w) => (
              <th key={w} className="pr-4 font-normal capitalize">
                {w}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {WHO.map((who) => (
            <tr key={who}>
              <th className="pr-4 text-left font-normal capitalize">{label(who)}</th>
              {WHAT.map((what) => (
                <td key={what} className="pr-4">
                  <input
                    type="checkbox"
                    aria-label={`${who} ${what}`}
                    checked={(perm & bitFor(who, what)) !== 0}
                    onChange={() => onPerm(toggleBit(perm, who, what))}
                    className="h-4 w-4"
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <TextField
        label="As a number (what chmod takes)"
        value={octal}
        inputMode="numeric"
        className="w-28 font-mono"
        error={parseOctal(octal) === undefined ? "Three or four digits from 0 to 7, like 644 or 0750." : undefined}
        hint={<span className="font-mono">{formatPerm(perm)}</span>}
        onChange={(e) => {
          onOctal(e.target.value);
          const parsed = parseOctal(e.target.value);
          if (parsed !== undefined) onParsed(parsed);
        }}
      />
      {isWorldWritable(perm) ? (
        <p role="alert" className="rounded-md border border-danger bg-danger-soft p-3 text-sm">
          Everyone on the server could change this{perm === 0o777 ? " (777)" : ""}: any account, and any app that is broken into. It is almost never the fix for
          &quot;Permission denied&quot;; give the right owner or group access instead (the guide shows how).
        </p>
      ) : null}
    </>
  );
}

export function ChownDialog({ ctx, onClose, entry, accounts }: Base & { entry: Entry; accounts: Accounts }) {
  const path = joinPath(ctx.dir, entry.name);
  const [owner, setOwner] = useState(entry.owner);
  const t = useTarget(ctx, path);
  const [group, setGroup] = useState(entry.group);
  const [recursive, setRecursive] = useState(false);
  return (
    <ActionDialog
      title={`Owner of ${entry.name}`}
      account="root"
      command={terminal.chown(path, owner, group, recursive)}
      confirmLabel="Change owner"
      reauthAction="change the owner"
      protectedReason={t.protectedReason}
      confirmName={entry.name}
      onClose={onClose}
      onConfirm={async (confirm) => afterChange(ctx, await explorerApi.chown(path, ctx.mode, owner, group, recursive, confirm))}
    >
      <LabeledSelect label="Owner" value={owner} onChange={setOwner} options={accounts.users.map((u) => ({ value: u.name, label: u.name, detail: `uid ${u.uid}` }))} />
      <LabeledSelect label="Group" value={group} onChange={setGroup} options={accounts.groups.map((g) => ({ value: g.name, label: g.name, detail: `gid ${g.gid}` }))} />
      {entry.kind === "dir" ? (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={recursive} onChange={(e) => setRecursive(e.target.checked)} className="h-4 w-4" />
          Also everything inside (-R)
        </label>
      ) : null}
    </ActionDialog>
  );
}

export function CompressDialog({ ctx, onClose, names }: Base & { names: string[] }) {
  const [format, setFormat] = useState<"tar.gz" | "zip">("tar.gz");
  const t = useTarget(ctx, ctx.dir);
  const [name, setName] = useState(`${names.length === 1 ? (names[0] ?? "archive") : baseName(ctx.dir) || "archive"}.tar.gz`);
  const clean = cleanName(name);
  return (
    <ActionDialog
      title={`Compress ${names.length === 1 ? names[0] : `${names.length} items`}`}
      account={t.account}
      command={terminal.compress(ctx.dir, names, clean ?? name, format, ctx.mode === "root")}
      confirmLabel="Compress"
      reauthAction="compress them"
      disabled={!clean}
      onClose={onClose}
      onConfirm={async () => {
        const job = await explorerApi.compress({ dir: ctx.dir, names, name: clean ?? name, format, mode: ctx.mode });
        ctx.onJob(job.jobId);
        ctx.onDone();
      }}
    >
      <LabeledSelect
        label="Format"
        value={format}
        onChange={(value) => {
          const next = value === "zip" ? "zip" : "tar.gz";
          setFormat(next);
          setName(name.replace(/\.(tar\.gz|zip)$/, "") + `.${next}`);
        }}
        options={[
          { value: "tar.gz", label: ".tar.gz", detail: "keeps Linux permissions" },
          { value: "zip", label: ".zip", detail: "opens anywhere" },
        ]}
      />
      <TextField label="Archive name" value={name} onChange={(e) => setName(e.target.value)} className="font-mono" spellCheck={false} />
    </ActionDialog>
  );
}

export function ExtractDialog({ ctx, onClose, entry }: Base & { entry: Entry }) {
  const path = joinPath(ctx.dir, entry.name);
  const t = useTarget(ctx, ctx.dir);
  const [dest, setDest] = useState(joinPath(parentOf(path), entry.name.replace(/\.(tar\.gz|tgz|tar|zip)$/i, "")));
  return (
    <ActionDialog
      title={`Unpack ${entry.name}`}
      account={t.account}
      command={terminal.extract(path, dest, ctx.mode === "root")}
      confirmLabel="Unpack"
      reauthAction="unpack it"
      disabled={!dest.startsWith("/")}
      onClose={onClose}
      onConfirm={async () => {
        const job = await explorerApi.extract(path, dest, ctx.mode);
        ctx.onJob(job.jobId);
        ctx.onDone();
      }}
    >
      <TextField
        label="Unpack into"
        hint="Nothing already there is overwritten. An entry that would land outside this folder stops it (zip slip), and so does an archive that unpacks to more than the free space (a zip bomb)."
        value={dest}
        onChange={(e) => setDest(e.target.value)}
        className="font-mono"
        spellCheck={false}
      />
    </ActionDialog>
  );
}
