import { ChevronDown, ChevronRight } from "lucide-react";
import { memo, useState } from "react";
import { cn } from "@/lib/cn";
import type { AnsiTone } from "@/lib/logs/ansi";
import { highlightParts, httpDetails, LEVEL_LABEL, lineTime } from "@/lib/logs/log-format";
import type { LogLevel, LogLine } from "@/lib/logs/parse-log-line";

const TONE_CLASS: Record<AnsiTone, string> = {
  danger: "text-danger",
  amber: "text-amber-strong",
  signal: "text-signal-strong",
  "series-1": "text-series-1",
  "series-2": "text-series-2",
  muted: "text-muted-foreground",
};

const LEVEL_BADGE: Record<LogLevel, string> = {
  error: "bg-danger-soft text-danger",
  warn: "bg-amber-soft text-amber-strong",
  notice: "bg-signal-soft text-signal-strong",
  info: "text-muted-foreground",
  debug: "text-muted-foreground/70",
};

/** Message colour by level: errors red, warnings amber, debug faded. */
const LEVEL_TEXT: Partial<Record<LogLevel, string>> = {
  error: "text-danger",
  warn: "text-amber-strong",
  debug: "text-muted-foreground",
};

/** Status badge by class: 2xx fine, 3xx a redirect, 4xx the client's fault, 5xx the server's. */
function statusBadge(status: number): string {
  if (status >= 500) return "bg-danger-soft text-danger";
  if (status >= 400) return "bg-amber-soft text-amber-strong";
  if (status >= 300) return "text-series-1";
  return "bg-signal-soft text-signal-strong";
}

interface LogRowProps {
  line: LogLine;
  search: RegExp | undefined;
  showNumbers: boolean;
  showSource: boolean;
  wrap: boolean;
  now: Date;
}

function Marked({ text, search, className }: { text: string; search: RegExp | undefined; className?: string }) {
  return (
    <span className={className}>
      {highlightParts(text, search).map((part, i) =>
        part.match ? (
          <mark key={i} className="rounded-sm bg-amber-soft text-foreground">
            {part.text}
          </mark>
        ) : (
          part.text
        ),
      )}
    </span>
  );
}

function Message({ line, search }: { line: LogLine; search: RegExp | undefined }) {
  if (line.http) {
    const details = httpDetails(line.http);
    return (
      <>
        {line.http.method ? <span className="font-semibold">{line.http.method} </span> : null}
        <Marked text={line.http.path ?? line.message} search={search} />
        {details.length ? <Marked className="text-muted-foreground" text={` · ${details.join(" · ")}`} search={search} /> : null}
      </>
    );
  }
  if (line.segments && !search) {
    return (
      <>
        {line.segments.map((s, i) => (
          <span key={i} className={cn(s.tone && TONE_CLASS[s.tone], s.bold && "font-semibold")}>
            {s.text}
          </span>
        ))}
      </>
    );
  }
  return <Marked text={line.message} search={search} />;
}

/** One line of a log view: number, time, level, source, message (and JSON, opened on demand). */
export const LogRow = memo(function LogRow({ line, search, showNumbers, showSource, wrap, now }: LogRowProps) {
  const [open, setOpen] = useState(false);

  if (line.header) {
    return (
      <div className="sticky top-0 z-[1] border-y border-border bg-surface px-3 py-1 text-[11px] font-semibold text-muted-foreground">
        {line.message}
      </div>
    );
  }

  const time = lineTime(line, now);
  const badge = line.http ? (
    <span className={cn("rounded px-1 text-center font-semibold tabular-nums", statusBadge(line.http.status))}>{line.http.status}</span>
  ) : line.level ? (
    <span className={cn("rounded px-1 text-center text-[10px] font-semibold tracking-wide", LEVEL_BADGE[line.level])}>
      {LEVEL_LABEL[line.level]}
    </span>
  ) : null;

  return (
    <div
      className={cn(
        // Phones put the time, level and source on a line of their own so the message gets the full width.
        "flex flex-wrap items-baseline gap-x-2 px-3 py-0.5 hover:bg-muted/50 sm:flex-nowrap",
        // Off-screen rows skip layout, which keeps 5,000 lines smooth.
        "[contain-intrinsic-size:auto_1.25rem] [content-visibility:auto]",
        line.level === "error" && "bg-danger-soft/30",
      )}
    >
      {showNumbers ? <span className="w-10 shrink-0 text-right text-muted-foreground/70 tabular-nums select-none">{line.n}</span> : null}
      {time ? (
        <span className="shrink-0 whitespace-nowrap text-muted-foreground tabular-nums" title={line.time?.toString() ?? `${line.timeText} (the server's time)`}>
          {time}
        </span>
      ) : null}
      <span className="flex w-11 shrink-0 justify-center">{badge}</span>
      {showSource ? (
        <span className="min-w-0 truncate text-muted-foreground sm:w-36 sm:shrink-0" title={line.source}>
          {line.source ? <Marked text={line.source} search={search} /> : null}
        </span>
      ) : null}
      <span
        className={cn(
          "w-full min-w-0 sm:w-auto sm:flex-1",
          wrap ? "break-words whitespace-pre-wrap" : "whitespace-pre",
          line.level && !line.http && LEVEL_TEXT[line.level],
        )}
      >
        {line.json ? (
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            aria-label={open ? "Hide the JSON" : "Show the JSON"}
            className="mr-1 inline-flex translate-y-0.5 rounded text-muted-foreground hover:text-foreground"
          >
            {open ? <ChevronDown aria-hidden className="h-3.5 w-3.5" /> : <ChevronRight aria-hidden className="h-3.5 w-3.5" />}
          </button>
        ) : null}
        <Message line={line} search={search} />
        {line.json && open ? (
          <pre className="mt-1 overflow-x-auto rounded border border-border bg-surface p-2 text-foreground">{JSON.stringify(line.json, null, 2)}</pre>
        ) : null}
      </span>
    </div>
  );
});
