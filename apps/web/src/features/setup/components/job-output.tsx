import { useMemo } from "react";
import { LogView } from "@/components/logs/log-view";
import { parseLogLine } from "@/lib/logs/parse-log-line";
import type { JobLine } from "../setup-contracts";

interface JobOutputProps {
  lines: JobLine[];
  running: boolean;
  /** For the downloaded file's name. */
  jobId?: string;
}

/**
 * The commands' own output, like a terminal (apt's and npm's colours
 * included). Stays at the newest line while the job runs, unless the
 * reader scrolled up to look at something.
 */
export function JobOutput({ lines, running, jobId }: JobOutputProps) {
  const logLines = useMemo(() => lines.map((l) => parseLogLine(l.text, l.seq, "plain")), [lines]);

  if (lines.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {running ? "Waiting for output…" : "No output kept for this job: output lives in memory until the panel's helper restarts."}
      </p>
    );
  }

  return (
    <LogView
      lines={logLines}
      downloadName={jobId ? `job-${jobId}.log` : "job.log"}
      following={running}
      heightClass="max-h-[28rem]"
      aria-label="Command output"
    />
  );
}
