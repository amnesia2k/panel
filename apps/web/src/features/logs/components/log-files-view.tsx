import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useState } from "react";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { formatBytes } from "@/features/monitoring/monitoring-format";
import { cn } from "@/lib/cn";
import type { LogFile } from "../logs-contracts";
import { useLogFiles } from "../logs-hooks";
import { LogFileViewer } from "./log-file-viewer";

const GROUP_LABEL: Record<LogFile["group"], string> = {
  nginx: "Nginx (sites)",
  pm2: "PM2 (Node apps)",
  system: "System",
  other: "Other",
};
const GROUP_ORDER: LogFile["group"][] = ["nginx", "pm2", "system", "other"];

/** Log files under /var/log and PM2's folders; one opens beside the list. */
export function LogFilesView({ file }: { file?: string }) {
  const files = useLogFiles();
  const [query, setQuery] = useState("");

  if (file) {
    return (
      <div className="flex flex-col gap-3">
        <Link to="/logs" search={{ tab: "files" }} className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft aria-hidden className="h-4 w-4" />
          All log files
        </Link>
        <h2 className="font-mono text-sm font-medium break-all">{file}</h2>
        <LogFileViewer path={file} />
      </div>
    );
  }

  const needle = query.trim().toLowerCase();
  const shown = (files.data ?? []).filter((f) => !needle || f.path.toLowerCase().includes(needle));
  return (
    <div className="flex flex-col gap-3">
      <input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Find a file, e.g. nginx or auth"
        aria-label="Find a log file"
        className="h-9 rounded-md border border-border bg-surface px-3 text-sm"
      />
      {files.isPending ? <LoadingState label="Listing log files…" /> : null}
      {files.isError ? <ErrorState message={files.error.message} /> : null}
      {GROUP_ORDER.map((group) => {
        const inGroup = shown.filter((f) => f.group === group);
        if (inGroup.length === 0) return null;
        return (
          <section key={group} className="flex flex-col gap-1">
            <h3 className="text-xs font-medium tracking-wider text-muted-foreground uppercase">{GROUP_LABEL[group]}</h3>
            <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
              {inGroup.map((f) => (
                <li key={f.path}>
                  <Link
                    to="/logs"
                    search={{ tab: "files", file: f.path }}
                    className={cn("flex flex-wrap items-center justify-between gap-x-4 gap-y-0.5 px-4 py-2 hover:bg-muted/60", f.size === 0 && "text-muted-foreground")}
                  >
                    <span className="min-w-0 font-mono text-sm break-all">{f.path}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {formatBytes(f.size)} · {new Date(f.modified).toLocaleString()}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {files.data && shown.length === 0 ? <p className="text-sm text-muted-foreground">No log file matches.</p> : null}
    </div>
  );
}
