import { Link } from "@tanstack/react-router";
import { File, Folder, Link2, Lock } from "lucide-react";
import { Panel, PanelBody } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import type { FileEntry } from "../files-contracts";
import { useFolder } from "../files-hooks";
import { formatBytes, joinPath } from "../format";

/** What one folder inside the app's folder holds: folders first. */
export function FolderListing({ dir, path }: { dir: string; path: string }) {
  const folder = useFolder(dir, path);
  if (folder.isPending) return <LoadingState />;
  if (folder.isError) return <ErrorState message={folder.error.message} />;
  const { entries, truncated } = folder.data;
  return (
    <Panel>
      <PanelBody>
        {entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">This folder is empty.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {entries.map((entry) => (
              <EntryRow key={entry.name} dir={dir} path={path} entry={entry} />
            ))}
          </ul>
        )}
        {truncated ? (
          <p className="mt-3 text-sm text-muted-foreground">This folder has more entries than the panel lists (the first 5,000 are shown).</p>
        ) : null}
      </PanelBody>
    </Panel>
  );
}

function EntryRow({ dir, path, entry }: { dir: string; path: string; entry: FileEntry }) {
  const target = joinPath(path, entry.name);
  const isFolder = entry.kind === "dir";
  const Icon = isFolder ? Folder : entry.kind === "link" ? Link2 : File;
  const modified = new Date(entry.modified);
  return (
    <li className="flex items-center gap-3 py-2 text-sm">
      <Icon aria-hidden className={`h-4 w-4 shrink-0 ${isFolder ? "text-signal-strong" : "text-muted-foreground"}`} />
      {entry.kind === "other" ? (
        <span className="min-w-0 truncate font-mono text-muted-foreground">{entry.name}</span>
      ) : (
        <Link
          to="/files"
          search={isFolder ? { dir, path: target } : { dir, path, file: target }}
          className="min-w-0 truncate font-mono hover:underline"
        >
          {entry.name}
        </Link>
      )}
      {entry.secret ? (
        <span className="inline-flex items-center gap-1 text-xs text-amber-strong" title="May hold passwords or keys">
          <Lock aria-hidden className="h-3 w-3" />
          secret
        </span>
      ) : null}
      <span className="ml-auto hidden shrink-0 text-xs text-muted-foreground sm:inline">
        {isFolder ? "" : formatBytes(entry.size)}
      </span>
      <time dateTime={entry.modified} className="hidden w-36 shrink-0 text-right text-xs text-muted-foreground md:inline">
        {modified.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
      </time>
    </li>
  );
}
