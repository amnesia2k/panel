import { Copy, Download, Pause, Play, RefreshCw } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { cn } from "@/lib/cn";
import type { JournalFilters, JournalSince } from "../logs-contracts";
import { downloadText, entryTime, journalText, PRIORITY_OPTIONS, priorityClass, priorityName, searchMatcher, SINCE_OPTIONS } from "../logs-format";
import { useJournalFeed } from "./use-journal-feed";

const LINE_OPTIONS = [100, 300, 1000, 5000].map((n) => ({ value: String(n), label: `${n} lines` }));

/** The systemd journal: filter by service, level and time, search, follow, copy or download. */
export function JournalView({ initialUnit = "" }: { initialUnit?: string }) {
  const [unit, setUnit] = useState(initialUnit);
  const [appliedUnit, setAppliedUnit] = useState(initialUnit);
  const [priority, setPriority] = useState("");
  const [since, setSince] = useState("");
  const [lines, setLines] = useState(300);
  const [search, setSearch] = useState("");
  const [follow, setFollow] = useState(false);
  const [copied, setCopied] = useState(false);

  const filters: JournalFilters = {
    lines,
    ...(appliedUnit.trim() ? { unit: appliedUnit.trim() } : {}),
    ...(priority ? { priority: Number(priority) } : {}),
    ...(since ? { since: since as JournalSince } : {}),
  };
  const { first, entries, followError } = useJournalFeed(filters, follow);
  const match = searchMatcher(search);
  const shown = match ? entries.filter((e) => match(e.message) || match(e.unit)) : entries;

  const copy = async () => {
    await navigator.clipboard.writeText(journalText(shown));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="flex flex-col gap-3">
      <form
        className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4"
        onSubmit={(event) => {
          event.preventDefault();
          setAppliedUnit(unit);
        }}
      >
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Service
          <input
            value={unit}
            onChange={(event) => setUnit(event.target.value)}
            onBlur={() => setAppliedUnit(unit)}
            placeholder="All, or e.g. nginx"
            autoCapitalize="none"
            spellCheck={false}
            className="h-9 rounded-md border border-input bg-surface px-3 font-mono text-sm text-foreground"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Level
          <Select value={priority} options={PRIORITY_OPTIONS} onChange={setPriority} aria-label="Level" />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          When
          <Select value={since} options={SINCE_OPTIONS} onChange={setSince} aria-label="When" />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          How many
          <Select value={String(lines)} options={LINE_OPTIONS} onChange={(v) => setLines(Number(v))} aria-label="How many lines" />
        </label>
      </form>
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search the lines (text or a regular expression)"
          aria-label="Search the lines"
          className="h-8 min-w-0 flex-1 rounded-md border border-input bg-surface px-3 text-sm"
        />
        <Button variant={follow ? "primary" : "outline"} size="sm" aria-pressed={follow} onClick={() => setFollow((on) => !on)}>
          {follow ? <Pause aria-hidden className="h-3.5 w-3.5" /> : <Play aria-hidden className="h-3.5 w-3.5" />}
          {follow ? "Following" : "Follow"}
        </Button>
        <Button variant="outline" size="sm" onClick={() => void first.refetch()} isPending={first.isFetching} pendingLabel="Loading…">
          <RefreshCw aria-hidden className="h-3.5 w-3.5" />
          Reload
        </Button>
        <Button variant="ghost" size="sm" onClick={() => void copy()} disabled={shown.length === 0}>
          <Copy aria-hidden className="h-3.5 w-3.5" />
          {copied ? "Copied" : "Copy"}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => downloadText("journal.log", journalText(shown))} disabled={shown.length === 0}>
          <Download aria-hidden className="h-3.5 w-3.5" />
          Download
        </Button>
      </div>
      {first.isPending ? <LoadingState label="Reading the journal…" /> : null}
      {first.isError ? <ErrorState message={first.error.message} /> : null}
      {followError ? <ErrorState message={`Following paused: ${followError}`} /> : null}
      {first.data ? (
        <>
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {match ? `${shown.length} of ${entries.length} lines match` : `${entries.length} lines`}
            {follow ? ", new lines appear at the bottom" : ""}
          </p>
          <div className="max-h-[65vh] overflow-auto rounded-md bg-background py-2 font-mono text-xs">
            {shown.length === 0 ? <p className="px-3 text-muted-foreground">No lines.</p> : null}
            {shown.map((e, i) => (
              // Phones put time and unit on a line of their own, so the message gets the full width.
              <div
                key={`${e.time}-${i}`}
                className={cn("flex flex-wrap gap-x-3 px-3 py-0.5 hover:bg-muted/50 sm:flex-nowrap", priorityClass(e.priority))}
              >
                <span className="shrink-0 text-muted-foreground" title={e.time}>
                  {entryTime(e.time)}
                </span>
                <span className="min-w-0 truncate text-muted-foreground sm:w-40 sm:shrink-0" title={`${e.unit} · ${priorityName(e.priority)}`}>
                  {e.unit}
                </span>
                <span className="w-full min-w-0 break-words whitespace-pre-wrap sm:w-auto">{e.message}</span>
              </div>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}
