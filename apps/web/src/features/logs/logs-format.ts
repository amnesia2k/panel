import type { JournalEntry } from "./logs-contracts";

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

/**
 * A search as a regular expression when it is one, otherwise as plain
 * text; case is ignored either way. Undefined for an empty search.
 */
export function searchMatcher(search: string): ((text: string) => boolean) | undefined {
  const trimmed = search.trim();
  if (!trimmed) return undefined;
  try {
    const re = new RegExp(trimmed, "i");
    return (text) => re.test(text);
  } catch {
    const needle = trimmed.toLowerCase();
    return (text) => text.toLowerCase().includes(needle);
  }
}

/** New lines appended, keeping the newest MAX_KEPT_ENTRIES. */
export function appendEntries(kept: readonly JournalEntry[], more: readonly JournalEntry[]): JournalEntry[] {
  const all = [...kept, ...more];
  return all.length > MAX_KEPT_ENTRIES ? all.slice(all.length - MAX_KEPT_ENTRIES) : all;
}

/** "14:03:22", with the date when it isn't today (in the browser's time zone). */
export function entryTime(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  return d.toDateString() === now.toDateString() ? time : `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${time}`;
}

/** The lines as journalctl would print them, for copying and downloading. */
export function journalText(entries: readonly JournalEntry[]): string {
  return entries.map((e) => `${e.time} ${e.unit}[${priorityName(e.priority)}]: ${e.message}`).join("\n") + (entries.length ? "\n" : "");
}

/** Saves text as a file through the browser. */
export function downloadText(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
