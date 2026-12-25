import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { useContainerLogs } from "../docker-hooks";

const LINE_OPTIONS = [100, 300, 1000, 5000].map((n) => ({ value: String(n), label: String(n) }));

/** A container's newest output, in a drawer-sized dialog. */
export function ContainerLogsDialog({ id, name, onClose }: { id: string; name: string; onClose: () => void }) {
  const [lines, setLines] = useState(300);
  const logs = useContainerLogs(id, lines);
  return (
    <Dialog open size="lg" onClose={onClose} title={`Logs: ${name}`} description="Its output, newest at the bottom, with Docker's timestamps.">
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <div className="flex items-center gap-2">
            Last
            <Select size="sm" className="w-24" aria-label="How many log lines" value={String(lines)} options={LINE_OPTIONS} onChange={(v) => setLines(Number(v))} />
            lines
          </div>
          <Button variant="outline" size="sm" onClick={() => void logs.refetch()} isPending={logs.isFetching} pendingLabel="Loading…">
            <RefreshCw aria-hidden className="h-3.5 w-3.5" />
            Refresh
          </Button>
        </div>
        {logs.isPending ? <LoadingState /> : null}
        {logs.isError ? <ErrorState message={logs.error.message} /> : null}
        {logs.data !== undefined ? (
          <pre className="max-h-[60vh] overflow-auto rounded-md bg-background px-3 py-2 font-mono text-xs whitespace-pre-wrap">
            {logs.data.trim() || "No output yet."}
          </pre>
        ) : null}
      </div>
    </Dialog>
  );
}
