import { RefreshCw } from "lucide-react";
import { useMemo, useState } from "react";
import { LogView } from "@/components/logs/log-view";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { guessAppLogFormat, parseLogText } from "@/lib/logs/parse-log-line";
import { useAppLogs } from "../apps-hooks";

const LINE_OPTIONS = [100, 300, 1000, 2000].map((n) => ({ value: String(n), label: `${n} lines` }));

/** The app's newest output (PM2's log files, or docker compose logs). */
export function AppLogs({ name }: { name: string }) {
  const [lines, setLines] = useState<number>(300);
  const logs = useAppLogs(name, lines);
  const text = logs.data;
  const logLines = useMemo(() => (text ? parseLogText(text, guessAppLogFormat(text)) : []), [text]);
  return (
    <Panel>
      <PanelHeader title="Logs" />
      <PanelBody className="flex flex-col gap-3">
        {logs.isPending ? <LoadingState /> : null}
        {logs.isError ? <ErrorState message={logs.error.message} /> : null}
        {logs.data !== undefined ? (
          <LogView
            lines={logLines}
            downloadName={`${name}.log`}
            emptyText="No output yet."
            heightClass="max-h-[28rem]"
            summary={`Last ${logLines.length} lines`}
            aria-label={`Logs of ${name}`}
            toolbar={
              <>
                <Select size="sm" className="w-32" aria-label="How many log lines" value={String(lines)} options={LINE_OPTIONS} onChange={(choice) => setLines(Number(choice))} />
                <Button variant="outline" size="sm" onClick={() => void logs.refetch()} isPending={logs.isFetching} pendingLabel="Loading…">
                  <RefreshCw aria-hidden className="h-3.5 w-3.5" />
                  Refresh
                </Button>
              </>
            }
          />
        ) : null}
      </PanelBody>
    </Panel>
  );
}
