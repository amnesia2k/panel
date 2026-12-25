import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { useMemo } from "react";
import { LogView } from "@/components/logs/log-view";
import { InlineError } from "@/components/ui/inline-error";
import { parseLogText } from "@/lib/logs/parse-log-line";
import type { UpdateRun } from "../updates-contracts";

/** The last update from the browser: running, done, or failed and rolled back. */
export function UpdateProgress({ run, version }: { run: UpdateRun; version: string }) {
  const log = run.log;
  const logLines = useMemo(() => parseLogText(log ?? "", "plain"), [log]);
  const started = new Date(run.startedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  if (run.running) {
    return (
      <div role="status" className="flex flex-col gap-1 rounded-md border border-border bg-surface px-3 py-3 text-sm">
        <p className="flex items-center gap-2 font-medium">
          <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
          Updating to {run.to}…
        </p>
        <p className="text-muted-foreground">
          The panel restarts and logs everyone out. This page reconnects by itself; if it asks you to log in, do, and come back to
          Settings for the result.
        </p>
      </div>
    );
  }
  const ok = run.exitCode === 0 && version === run.to;
  return (
    <div className="flex flex-col gap-2 text-sm">
      {ok ? (
        <p className="flex items-center gap-2 text-signal-strong">
          <CheckCircle2 aria-hidden className="h-4 w-4" />
          Updated from {run.from} to {run.to} ({started}).
        </p>
      ) : (
        <InlineError className="flex items-center gap-2">
          <XCircle aria-hidden className="h-4 w-4 shrink-0" />
          The update to {run.to} ({started}) failed and was rolled back: Panel {version} is running. The log below says why.
        </InlineError>
      )}
      {run.log ? (
        <details>
          <summary className="cursor-pointer text-muted-foreground">The installer's log</summary>
          <div className="mt-2">
            <LogView lines={logLines} downloadName={`panel-update-${run.to}.log`} heightClass="max-h-80" aria-label="The installer's log" />
          </div>
        </details>
      ) : null}
    </div>
  );
}
