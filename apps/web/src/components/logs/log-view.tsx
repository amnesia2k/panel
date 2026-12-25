import { ArrowDown, Copy, Download, Hash, WrapText } from "lucide-react";
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { downloadText, linesText, searchMatcher, searchRegExp } from "@/lib/logs/log-format";
import type { LogLine } from "@/lib/logs/parse-log-line";
import { LogRow } from "./log-row";

/** Distance from the bottom (px) that still counts as "at the newest line". */
const STICK_SLACK_PX = 24;

interface LogViewProps {
  lines: readonly LogLine[];
  /** File name for Download. */
  downloadName: string;
  /** New lines arrive at the bottom: stay there unless the reader scrolled up. */
  following?: boolean;
  /** Start at the newest line (the bottom) when the lines first arrive. */
  startAtBottom?: boolean;
  /** Controls of the page's own (how many lines, Follow, Reload), shown before the view's. */
  toolbar?: ReactNode;
  /** Shown above the lines, e.g. "Last 300 lines (the file is longer)". */
  summary?: string;
  emptyText?: string;
  /** Height cap of the scrolling area. */
  heightClass?: string;
  "aria-label"?: string;
}

/**
 * Every log in the panel, shown the same way: aligned columns (time in
 * the browser's time zone, level, source, message), colours from the
 * level, an Nginx request's status, or the line's own terminal colours,
 * JSON lines that open, search with the matches marked, wrapping and
 * line numbers on demand, and a "Jump to newest" button while following.
 * Everything is rendered as React text: a log line is never HTML.
 */
export function LogView({
  lines,
  downloadName,
  following = false,
  startAtBottom = true,
  toolbar,
  summary,
  emptyText = "No lines.",
  heightClass = "max-h-[65vh]",
  "aria-label": ariaLabel = "Log lines",
}: LogViewProps) {
  const [search, setSearch] = useState("");
  const [wrap, setWrap] = useState(true);
  const [numbers, setNumbers] = useState(false);
  const [copied, setCopied] = useState(false);
  const [behind, setBehind] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const placed = useRef(false);

  const re = useMemo(() => searchRegExp(search), [search]);
  const shown = useMemo(() => {
    const match = searchMatcher(search);
    return match ? lines.filter((l) => match(l.text)) : lines;
  }, [lines, search]);
  const showSource = useMemo(() => lines.some((l) => l.source), [lines]);
  // One clock per render, so every row agrees on what "today" is.
  const now = useMemo(() => new Date(), [lines]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (!placed.current && shown.length > 0) {
      placed.current = true;
      if (startAtBottom) el.scrollTop = el.scrollHeight;
      return;
    }
    if (!following) return;
    if (atBottom.current) el.scrollTop = el.scrollHeight;
    else setBehind(true);
  }, [shown, following, startAtBottom]);

  const jump = () => {
    const el = box.current;
    if (el) el.scrollTop = el.scrollHeight;
    atBottom.current = true;
    setBehind(false);
  };

  const copy = async () => {
    await navigator.clipboard.writeText(linesText(shown));
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {toolbar}
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search (text or a regular expression)"
          aria-label="Search the lines"
          className="h-8 min-w-40 flex-1 rounded-md border border-input bg-surface px-3 text-sm"
        />
        <Button variant={wrap ? "primary" : "ghost"} size="sm" aria-pressed={wrap} onClick={() => setWrap((w) => !w)} title="Wrap long lines">
          <WrapText aria-hidden className="h-3.5 w-3.5" />
          Wrap
        </Button>
        <Button variant={numbers ? "primary" : "ghost"} size="sm" aria-pressed={numbers} onClick={() => setNumbers((n) => !n)} title="Line numbers">
          <Hash aria-hidden className="h-3.5 w-3.5" />
          <span className="sr-only sm:not-sr-only">Numbers</span>
        </Button>
        <Button variant="ghost" size="sm" onClick={() => void copy()} disabled={shown.length === 0}>
          <Copy aria-hidden className="h-3.5 w-3.5" />
          {copied ? "Copied" : "Copy"}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => downloadText(downloadName, linesText(shown))} disabled={shown.length === 0}>
          <Download aria-hidden className="h-3.5 w-3.5" />
          Download
        </Button>
      </div>
      <p className="text-xs text-muted-foreground" aria-live="polite">
        {re ? `${shown.length} of ${lines.length} lines match` : (summary ?? `${lines.length} lines`)}
        {following ? ", new lines appear at the bottom" : ""}
      </p>
      <div className="relative">
        <div
          ref={box}
          tabIndex={0}
          role="log"
          aria-label={ariaLabel}
          onScroll={(event) => {
            const el = event.currentTarget;
            atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_SLACK_PX;
            if (atBottom.current && behind) setBehind(false);
          }}
          className={cn("overflow-auto rounded-md border border-border bg-background py-1 font-mono text-xs leading-5", heightClass)}
        >
          {shown.length === 0 ? <p className="px-3 py-1 text-muted-foreground">{re ? "No lines match." : emptyText}</p> : null}
          <div className={wrap ? undefined : "w-max min-w-full"}>
            {shown.map((line) => (
              <LogRow key={line.n} line={line} search={re} showNumbers={numbers} showSource={showSource} wrap={wrap} now={now} />
            ))}
          </div>
        </div>
        {behind ? (
          <Button size="sm" className="absolute right-4 bottom-3 shadow-md" onClick={jump}>
            <ArrowDown aria-hidden className="h-3.5 w-3.5" />
            Jump to newest
          </Button>
        ) : null}
      </div>
    </div>
  );
}
