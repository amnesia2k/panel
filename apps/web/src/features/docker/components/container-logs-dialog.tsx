import { Pause, Play, RefreshCw } from "lucide-react";
import { useMemo, useState } from "react";
import { LogView } from "@/components/logs/log-view";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { parseLogText } from "@/lib/logs/parse-log-line";
import { useContainerLogs } from "../docker-hooks";

const LINE_OPTIONS = [100, 300, 1000, 5000].map((n) => ({ value: String(n), label: `${n} lines` }));

/** A container's newest output, in a drawer-sized dialog; Follow keeps it current. */
export function ContainerLogsDialog({ id, name, onClose }: { id: string; name: string; onClose: () => void }) {
  const [lines, setLines] = useState(300);
  const [follow, setFollow] = useState(false);
  const logs = useContainerLogs(id, lines, follow);
  const text = logs.data;
  const logLines = useMemo(() => parseLogText(text?.trim() ?? "", "docker"), [text]);
  return (
    <Dialog open size="lg" onClose={onClose} title={`Logs: ${name}`} description="Its output, newest at the bottom, with Docker's timestamps in your time zone.">
      <div className="flex flex-col gap-3">
        {logs.isPending ? <LoadingState /> : null}
        {logs.isError ? <ErrorState message={logs.error.message} /> : null}
        {logs.data !== undefined ? (
          <LogView
            lines={logLines}
            downloadName={`${name}.log`}
            following={follow}
            emptyText="No output yet."
            heightClass="max-h-[60vh]"
            summary={`Last ${logLines.length} lines`}
            aria-label={`Logs of ${name}`}
            toolbar={
              <>
                <Select size="sm" className="w-32" aria-label="How many log lines" value={String(lines)} options={LINE_OPTIONS} onChange={(v) => setLines(Number(v))} />
                <Button variant={follow ? "primary" : "outline"} size="sm" aria-pressed={follow} onClick={() => setFollow((on) => !on)}>
                  {follow ? <Pause aria-hidden className="h-3.5 w-3.5" /> : <Play aria-hidden className="h-3.5 w-3.5" />}
                  {follow ? "Following" : "Follow"}
                </Button>
                <Button variant="outline" size="sm" onClick={() => void logs.refetch()} isPending={logs.isFetching && !follow} pendingLabel="Loading…">
                  <RefreshCw aria-hidden className="h-3.5 w-3.5" />
                  Refresh
                </Button>
              </>
            }
          />
        ) : null}
      </div>
    </Dialog>
  );
}
