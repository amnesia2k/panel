import { useEffect, useRef } from "react";
import type { JobLine } from "../setup-contracts";

/** Distance from the bottom (px) that still counts as "following" the output. */
const FOLLOW_SLACK_PX = 24;

interface JobOutputProps {
  lines: JobLine[];
  running: boolean;
}

/**
 * The commands' own output, like a terminal. Stays scrolled to the newest
 * line unless the reader scrolled up to look at something.
 */
export function JobOutput({ lines, running }: JobOutputProps) {
  const box = useRef<HTMLPreElement>(null);
  const following = useRef(true);

  useEffect(() => {
    const element = box.current;
    if (element && following.current) element.scrollTop = element.scrollHeight;
  }, [lines]);

  if (lines.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {running ? "Waiting for output…" : "No output kept for this job: output lives in memory until the panel's helper restarts."}
      </p>
    );
  }

  return (
    <pre
      ref={box}
      tabIndex={0}
      aria-label="Command output"
      onScroll={(event) => {
        const element = event.currentTarget;
        following.current = element.scrollHeight - element.scrollTop - element.clientHeight < FOLLOW_SLACK_PX;
      }}
      className="max-h-[28rem] overflow-auto rounded-md border border-border bg-background p-3 font-mono text-xs leading-5"
    >
      {lines.map((line) => (
        <div key={line.seq} className="whitespace-pre-wrap break-words">
          {line.text}
        </div>
      ))}
    </pre>
  );
}
