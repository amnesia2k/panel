import { Button } from "@/components/ui/button";
import { formatBytes } from "@/features/files/format";
import { terminal } from "../terminal";
import type { useUploads } from "../use-uploads";
import { TerminalHint } from "./terminal-hint";

interface UploadListProps {
  uploads: ReturnType<typeof useUploads>;
  /** Where they go and as whom, for the scp line. */
  dir: string;
  account: string;
}

export function UploadList({ uploads, dir, account }: UploadListProps) {
  if (uploads.rows.length === 0) return null;
  const busy = uploads.rows.some((r) => r.state === "sending" || r.state === "waiting");
  return (
    <section aria-label="Uploads" className="flex flex-col gap-2 rounded-md border border-border bg-surface p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-medium">Uploads</h2>
        {busy ? (
          <Button size="sm" variant="ghost" onClick={uploads.cancel}>
            Stop
          </Button>
        ) : (
          <Button size="sm" variant="ghost" onClick={uploads.clear}>
            Clear
          </Button>
        )}
      </div>
      <ul className="flex max-h-48 flex-col gap-1.5 overflow-auto">
        {uploads.rows.map((r) => (
          <li key={r.name} className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate font-mono text-xs">{r.name}</span>
              <span className="text-xs text-muted-foreground">
                {r.state === "done" ? "done" : `${formatBytes(r.sent)} of ${formatBytes(r.size)}`}
              </span>
              {r.state === "exists" ? (
                <Button size="sm" variant="outline" onClick={() => void uploads.replace(r.name)}>
                  Replace
                </Button>
              ) : null}
            </div>
            <progress className="h-1.5 w-full" value={r.size === 0 ? 1 : r.sent} max={r.size === 0 ? 1 : r.size} aria-label={`${r.name} upload`} />
            {r.error ? <p className="text-xs text-danger">{r.error}</p> : null}
          </li>
        ))}
      </ul>
      <TerminalHint command={terminal.upload(uploads.rows[0]?.name ?? "file", dir, account)} />
    </section>
  );
}
