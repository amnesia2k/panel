import { levelFromPriority, type LogLine, parseLogLine } from "@/lib/logs/parse-log-line";
import type { JournalEntry } from "./logs-contracts";

// Shared with every log view; kept importable from here for the Logs page.
export { downloadText, entryTime, searchMatcher } from "@/lib/logs/log-format";

/** The most journal lines kept on the page while following. */
export const MAX_KEPT_ENTRIES = 5000;

export const PRIORITY_OPTIONS = [
  { value: "", label: "Every level" },
  { value: "3", label: "Errors and worse" },
  { value: "4", label: "Warnings and worse" },
  { value: "5", label: "Notices and worse" },
  { value: "6", label: "Info and worse" },
] as const;

export const SINCE_OPTIONS = [
  { value: "", label: "Any time" },
  { value: "15m", label: "Last 15 minutes" },
  { value: "1h", label: "Last hour" },
  { value: "6h", label: "Last 6 hours" },
  { value: "24h", label: "Last 24 hours" },
  { value: "7d", label: "Last 7 days" },
  { value: "boot", label: "Since the last boot" },
] as const;

/** Text colour by syslog level: errors red, warnings amber, debug faded. */
export function priorityClass(priority: number): string {
  if (priority <= 3) return "text-danger";
  if (priority === 4) return "text-amber-strong";
  if (priority >= 7) return "text-muted-foreground";
  return "";
}

/** Short level names for the row, matching journalctl's. */
export function priorityName(priority: number): string {
  return ["emerg", "alert", "crit", "err", "warning", "notice", "info", "debug"][priority] ?? "info";
}


/** New lines appended, keeping the newest MAX_KEPT_ENTRIES. */
export function appendEntries(kept: readonly JournalEntry[], more: readonly JournalEntry[]): JournalEntry[] {
  const all = [...kept, ...more];
  return all.length > MAX_KEPT_ENTRIES ? all.slice(all.length - MAX_KEPT_ENTRIES) : all;
}


/** The lines as journalctl would print them, for copying and downloading. */
export function journalText(entries: readonly JournalEntry[]): string {
  return entries.map((e) => `${e.time} ${e.unit}[${priorityName(e.priority)}]: ${e.message}`).join("\n") + (entries.length ? "\n" : "");
}


/**
 * A journal entry as a log view line. journald's priority gives the level,
 * except that apps writing to stdout land at "info" whatever they said, so
 * there the message's own words (ERROR, a JSON level) decide.
 */
export function journalLine(entry: JournalEntry, n: number): LogLine {
  const parsed = parseLogLine(entry.message, n, "plain");
  const time = new Date(entry.time);
  return {
    ...parsed,
    text: `${entry.time} ${entry.unit}[${priorityName(entry.priority)}]: ${parsed.message}`,
    ...(Number.isNaN(time.getTime()) ? {} : { time }),
    source: entry.unit,
    level: entry.priority <= 5 ? levelFromPriority(entry.priority) : (parsed.level ?? levelFromPriority(entry.priority)),
  };
}
