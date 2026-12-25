import { GitBranch } from "lucide-react";
import type { GitStatus } from "../editor-contracts";
import { blockingChanges } from "../git-marks";

/**
 * What git says about the folder. Uncommitted changes to tracked files
 * matter here: the app's next deploy refuses to pull over them, so saving
 * on the server is only half a fix until it is committed.
 */
export function GitBanner({ status }: { status?: GitStatus }) {
  if (!status) return null;
  if (status.note) return <p className="text-xs text-muted-foreground">Git: {status.note}</p>;
  if (!status.repo) return null;
  const blocking = blockingChanges(status);
  const untracked = status.changes.length - blocking;
  const branch = status.branch === "" ? "a detached commit" : status.branch;
  if (status.changes.length === 0) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <GitBranch aria-hidden className="h-3.5 w-3.5" />
        Git checkout on {branch}, nothing changed since the last commit.
      </p>
    );
  }
  return (
    <div className="flex items-start gap-2 rounded-lg border border-amber/40 bg-amber-soft px-3 py-2 text-sm">
      <GitBranch aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-amber-strong" />
      <p>
        On {branch}:{" "}
        {blocking > 0 ? (
          <>
            <strong>{blocking} uncommitted change{blocking === 1 ? "" : "s"}</strong>. The next deploy refuses to pull until they are
            committed to the repository or discarded.
          </>
        ) : null}
        {untracked > 0 ? ` ${untracked} new file${untracked === 1 ? "" : "s"} git doesn't track yet.` : null}
        {status.truncated ? " (Only the first 2,000 are marked.)" : null}
      </p>
    </div>
  );
}
