import { Pause, Play, RefreshCw } from "lucide-react";
import { useMemo, useState } from "react";
import { LogView } from "@/components/logs/log-view";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { ApiRequestError } from "@/lib/api/request";
import { formatForPath, parseLogText } from "@/lib/logs/parse-log-line";
import { useLogFile } from "../logs-hooks";

const LINE_OPTIONS = [100, 300, 1000, 5000].map((n) => ({ value: String(n), label: `${n} lines` }));

interface LogFileViewerProps {
  path: string;
  /** Shown instead of the error when the file doesn't exist (yet). */
  missing?: string;
}

/**
 * A log file's newest lines with search, follow, copy and download. Shared
 * by Logs and each site's page; Nginx's access and error logs are read
 * into their fields (status, request, client), others by line shape.
 */
export function LogFileViewer({ path, missing }: LogFileViewerProps) {
  const [lines, setLines] = useState(300);
  const [follow, setFollow] = useState(false);
  const file = useLogFile(path, lines, follow);
  const text = file.data?.text;
  const logLines = useMemo(() => parseLogText(text ?? "", formatForPath(path)), [text, path]);
  const name = path.split("/").pop() ?? "log.txt";

  if (file.isError && missing && file.error instanceof ApiRequestError && file.error.status === 404) {
    return <p className="text-sm text-muted-foreground">{missing}</p>;
  }

  return (
    <div className="flex flex-col gap-3">
      {file.isPending ? <LoadingState /> : null}
      {file.isError ? <ErrorState message={file.error.message} /> : null}
      {file.data ? (
        <LogView
          lines={logLines}
          downloadName={name}
          following={follow}
          emptyText="Empty."
          summary={`Last ${logLines.length} lines${file.data.truncated ? " (the file is longer)" : ""}`}
          aria-label={`Lines of ${name}`}
          toolbar={
            <>
              <Select size="sm" className="w-32" aria-label="How many lines" value={String(lines)} options={LINE_OPTIONS} onChange={(v) => setLines(Number(v))} />
              <Button variant={follow ? "primary" : "outline"} size="sm" aria-pressed={follow} onClick={() => setFollow((on) => !on)}>
                {follow ? <Pause aria-hidden className="h-3.5 w-3.5" /> : <Play aria-hidden className="h-3.5 w-3.5" />}
                {follow ? "Following" : "Follow"}
              </Button>
              <Button variant="outline" size="sm" onClick={() => void file.refetch()} isPending={file.isFetching && !follow} pendingLabel="Loading…">
                <RefreshCw aria-hidden className="h-3.5 w-3.5" />
                Reload
              </Button>
            </>
          }
        />
      ) : null}
    </div>
  );
}
