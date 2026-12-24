import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { useAppLogs } from "../apps-hooks";

const LINE_CHOICES = [100, 300, 1000, 2000] as const;

/** The app's newest output (PM2's log files, or docker compose logs). */
export function AppLogs({ name }: { name: string }) {
  const [lines, setLines] = useState<number>(300);
  const logs = useAppLogs(name, lines);
  return (
    <Panel>
      <PanelHeader title="Logs" />
      <PanelBody className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <label className="flex items-center gap-2">
            Last
            <select value={lines} onChange={(event) => setLines(Number(event.target.value))} className="h-8 rounded-md border border-border bg-surface px-2">
              {LINE_CHOICES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            lines
          </label>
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
