import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { useAppLogs } from "../apps-hooks";

const LINE_OPTIONS = [100, 300, 1000, 2000].map((n) => ({ value: String(n), label: String(n) }));

/** The app's newest output (PM2's log files, or docker compose logs). */
export function AppLogs({ name }: { name: string }) {
  const [lines, setLines] = useState<number>(300);
  const logs = useAppLogs(name, lines);
  return (
    <Panel>
      <PanelHeader title="Logs" />
      <PanelBody className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <div className="flex items-center gap-2">
            Last
            <Select
              size="sm"
              className="w-24"
              aria-label="How many log lines"
              value={String(lines)}
              options={LINE_OPTIONS}
              onChange={(choice) => setLines(Number(choice))}
            />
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
          <pre className="max-h-[28rem] overflow-auto rounded-md bg-background px-3 py-2 font-mono text-xs whitespace-pre-wrap">
            {logs.data || "No output yet."}
          </pre>
        ) : null}
      </PanelBody>
    </Panel>
  );
}
