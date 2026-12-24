import { Copy, Download, Pause, Play, RefreshCw } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { ApiRequestError } from "@/lib/api/request";
import { downloadText, searchMatcher } from "../logs-format";
import { useLogFile } from "../logs-hooks";

const LINE_OPTIONS = [100, 300, 1000, 5000].map((n) => ({ value: String(n), label: `${n} lines` }));

interface LogFileViewerProps {
  path: string;
  /** Shown instead of the error when the file doesn't exist (yet). */
  missing?: string;
}

/** A log file's newest lines with search, follow, copy and download. Shared by Logs and each site's page. */
export function LogFileViewer({ path, missing }: LogFileViewerProps) {
  const [lines, setLines] = useState(300);
  const [follow, setFollow] = useState(false);
  const [search, setSearch] = useState("");
  const file = useLogFile(path, lines, follow);
  const match = searchMatcher(search);
  const all = file.data ? file.data.text.split("\n").filter((line, i, list) => line !== "" || i < list.length - 1) : [];
  const shown = match ? all.filter(match) : all;
  const name = path.split("/").pop() ?? "log.txt";

  if (file.isError && missing && file.error instanceof ApiRequestError && file.error.status === 404) {
    return <p className="text-sm text-muted-foreground">{missing}</p>;
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search (text or a regular expression)"
          aria-label="Search the lines"
          className="h-8 min-w-0 flex-1 rounded-md border border-border bg-surface px-3 text-sm"
        />
        <Select size="sm" className="w-32" aria-label="How many lines" value={String(lines)} options={LINE_OPTIONS} onChange={(v) => setLines(Number(v))} />
        <Button variant={follow ? "primary" : "outline"} size="sm" aria-pressed={follow} onClick={() => setFollow((on) => !on)}>
          {follow ? <Pause aria-hidden className="h-3.5 w-3.5" /> : <Play aria-hidden className="h-3.5 w-3.5" />}
          {follow ? "Following" : "Follow"}
        </Button>
        <Button variant="outline" size="sm" onClick={() => void file.refetch()} isPending={file.isFetching && !follow} pendingLabel="Loading…">
          <RefreshCw aria-hidden className="h-3.5 w-3.5" />
          Reload
        </Button>
        <Button variant="ghost" size="sm" disabled={shown.length === 0} onClick={() => void navigator.clipboard.writeText(shown.join("\n"))}>
          <Copy aria-hidden className="h-3.5 w-3.5" />
          Copy
        </Button>
        <Button variant="ghost" size="sm" disabled={shown.length === 0} onClick={() => downloadText(name, shown.join("\n") + "\n")}>
          <Download aria-hidden className="h-3.5 w-3.5" />
          Download
        </Button>
      </div>
      {file.isPending ? <LoadingState /> : null}
      {file.isError ? <ErrorState message={file.error.message} /> : null}
      {file.data ? (
        <>
          <p className="text-xs text-muted-foreground">
            {match ? `${shown.length} of ${all.length} lines match` : `Last ${all.length} lines`}
            {file.data.truncated ? " (the file is longer)" : ""}
          </p>
          <pre className="max-h-[65vh] overflow-auto rounded-md bg-background px-3 py-2 font-mono text-xs whitespace-pre-wrap">
            {shown.length ? shown.join("\n") : "Empty."}
          </pre>
        </>
      ) : null}
    </div>
  );
}
