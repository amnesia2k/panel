import { ChevronDown, ChevronRight, File, FilePlus, Folder, FolderPlus, Lock, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";
import { useFolder } from "@/features/files/files-hooks";
import type { FileEntry } from "@/features/files/files-contracts";
import { cn } from "@/lib/cn";
import type { FileChange } from "../editor-contracts";
import { CHANGE_LETTER } from "../git-marks";

/** What a tree row asks the page to do. */
export interface TreeActions {
  open: (path: string) => void;
  create: (folder: string, kind: "file" | "dir") => void;
  rename: (path: string, kind: FileEntry["kind"]) => void;
  remove: (path: string, kind: FileEntry["kind"]) => void;
}

interface TreeProps {
  dir: string;
  active?: string;
  dirty: Set<string>;
  changes: { files: Map<string, FileChange["status"]>; folders: Set<string> };
  actions: TreeActions;
}

const CHANGE_COLOR: Record<FileChange["status"], string> = {
  modified: "text-amber-strong",
  added: "text-signal-strong",
  untracked: "text-signal-strong",
  renamed: "text-signal-strong",
  deleted: "text-danger",
  conflicted: "text-danger",
};

/** The folder as a tree; each folder is listed when it is first opened. */
export function FileTree(props: TreeProps) {
  return (
    <div className="flex min-h-0 flex-col text-sm">
      <div className="flex items-center justify-between gap-2 border-b border-border px-2 py-1.5">
        <span className="truncate text-xs font-medium tracking-wide text-muted-foreground uppercase">Files</span>
        <span className="flex gap-0.5">
          <IconButton label="New file in the folder" onClick={() => props.actions.create("", "file")}>
            <FilePlus className="h-3.5 w-3.5" />
          </IconButton>
          <IconButton label="New folder in the folder" onClick={() => props.actions.create("", "dir")}>
            <FolderPlus className="h-3.5 w-3.5" />
          </IconButton>
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto py-1" role="tree" aria-label="Folder tree">
        <FolderChildren {...props} path="" depth={0} />
      </div>
    </div>
  );
}

function FolderChildren({ path, depth, ...props }: TreeProps & { path: string; depth: number }) {
  const folder = useFolder(props.dir, path);
  if (folder.isPending) return <p className="px-3 py-1 text-xs text-muted-foreground" style={{ paddingLeft: indent(depth) }}>Loading…</p>;
  if (folder.isError) return <p className="px-3 py-1 text-xs text-danger" style={{ paddingLeft: indent(depth) }}>{folder.error.message}</p>;
  return (
    <>
      {folder.data.entries.map((entry) => (
        <TreeRow key={entry.name} {...props} entry={entry} path={path === "" ? entry.name : `${path}/${entry.name}`} depth={depth} />
      ))}
      {folder.data.truncated ? (
        <p className="py-1 text-xs text-muted-foreground" style={{ paddingLeft: indent(depth) }}>
          More files than are listed.
        </p>
      ) : null}
    </>
  );
}

const indent = (depth: number) => `${0.5 + depth * 0.85}rem`;

function TreeRow({ entry, path, depth, ...props }: TreeProps & { entry: FileEntry; path: string; depth: number }) {
  const [expanded, setExpanded] = useState(false);
  const isDir = entry.kind === "dir";
  const change = props.changes.files.get(path);
  const changedInside = isDir && props.changes.folders.has(path);
  const activate = () => (isDir ? setExpanded(!expanded) : props.actions.open(path));

  return (
    <div role="treeitem" aria-expanded={isDir ? expanded : undefined} aria-selected={props.active === path}>
      <div
        className={cn(
          "group flex items-center gap-1 pr-1 hover:bg-muted",
          props.active === path ? "bg-muted font-medium" : "",
        )}
        style={{ paddingLeft: indent(depth) }}
      >
        <button type="button" onClick={activate} className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left" title={path}>
          {isDir ? (
            expanded ? (
              <ChevronDown aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <ChevronRight aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            )
          ) : (
            <span className="w-3.5 shrink-0" />
          )}
          {isDir ? <Folder aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : <File aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
          <span className={cn("truncate", change ? CHANGE_COLOR[change] : "")}>{entry.name}</span>
          {entry.secret ? <Lock aria-label="May hold secrets" className="h-3 w-3 shrink-0 text-amber-strong" /> : null}
          {props.dirty.has(path) ? <span aria-label="Not saved" className="h-1.5 w-1.5 shrink-0 rounded-full bg-foreground" /> : null}
        </button>
        <span className="flex shrink-0 gap-0.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
          {isDir ? (
            <>
              <IconButton label={`New file in ${entry.name}`} onClick={() => { setExpanded(true); props.actions.create(path, "file"); }}>
                <FilePlus className="h-3.5 w-3.5" />
              </IconButton>
              <IconButton label={`New folder in ${entry.name}`} onClick={() => { setExpanded(true); props.actions.create(path, "dir"); }}>
                <FolderPlus className="h-3.5 w-3.5" />
              </IconButton>
            </>
          ) : null}
          <IconButton label={`Rename ${entry.name}`} onClick={() => props.actions.rename(path, entry.kind)}>
            <Pencil className="h-3.5 w-3.5" />
          </IconButton>
          <IconButton label={`Delete ${entry.name}`} onClick={() => props.actions.remove(path, entry.kind)}>
            <Trash2 className="h-3.5 w-3.5" />
          </IconButton>
        </span>
        {change ? (
          <span className={cn("w-3 shrink-0 text-center font-mono text-[0.7rem]", CHANGE_COLOR[change])} title={change}>
            {CHANGE_LETTER[change]}
          </span>
        ) : changedInside ? (
          <span aria-label="Changes inside" className="mx-1 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-strong" />
        ) : null}
      </div>
      {isDir && expanded ? <FolderChildren {...props} path={path} depth={depth + 1} /> : null}
    </div>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="grid h-6 w-6 place-items-center rounded text-muted-foreground hover:bg-surface hover:text-foreground"
    >
      {children}
    </button>
  );
}
