import { Pause, Play, RefreshCw } from "lucide-react";
import { useMemo, useState } from "react";
import { LogView } from "@/components/logs/log-view";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import type { JournalFilters, JournalSince } from "../logs-contracts";
import { journalLine, PRIORITY_OPTIONS, SINCE_OPTIONS } from "../logs-format";
import { useJournalFeed } from "./use-journal-feed";

const LINE_OPTIONS = [100, 300, 1000, 5000].map((n) => ({ value: String(n), label: `${n} lines` }));

/** The systemd journal: filter by service, level and time, search, follow, copy or download. */
export function JournalView({ initialUnit = "" }: { initialUnit?: string }) {
  const [unit, setUnit] = useState(initialUnit);
  const [appliedUnit, setAppliedUnit] = useState(initialUnit);
  const [priority, setPriority] = useState("");
  const [since, setSince] = useState("");
  const [lines, setLines] = useState(300);
  const [follow, setFollow] = useState(false);

  const filters: JournalFilters = {
    lines,
    ...(appliedUnit.trim() ? { unit: appliedUnit.trim() } : {}),
    ...(priority ? { priority: Number(priority) } : {}),
    ...(since ? { since: since as JournalSince } : {}),
  };
  const { first, entries, followError } = useJournalFeed(filters, follow);
  const logLines = useMemo(() => entries.map((e, i) => journalLine(e, i + 1)), [entries]);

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
      {first.isPending ? <LoadingState label="Reading the journal…" /> : null}
      {first.isError ? <ErrorState message={first.error.message} /> : null}
      {followError ? <ErrorState message={`Following paused: ${followError}`} /> : null}
      {first.data ? (
        <LogView
          lines={logLines}
          downloadName="journal.log"
          following={follow}
          aria-label="Journal lines"
          toolbar={
            <>
              <Button variant={follow ? "primary" : "outline"} size="sm" aria-pressed={follow} onClick={() => setFollow((on) => !on)}>
                {follow ? <Pause aria-hidden className="h-3.5 w-3.5" /> : <Play aria-hidden className="h-3.5 w-3.5" />}
                {follow ? "Following" : "Follow"}
              </Button>
              <Button variant="outline" size="sm" onClick={() => void first.refetch()} isPending={first.isFetching} pendingLabel="Loading…">
                <RefreshCw aria-hidden className="h-3.5 w-3.5" />
                Reload
              </Button>
            </>
          }
        />
      ) : null}
    </div>
  );
}
