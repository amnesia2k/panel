import type { HttpRequestFields, LogLevel, LogLine } from "./parse-log-line";

/** The most lines a log view keeps and shows: renders fine without virtualizing. */
export const MAX_LOG_LINES = 5000;

/**
 * A search as a regular expression when it is one, otherwise as plain
 * text; case is ignored either way. Undefined for an empty search.
 */
export function searchMatcher(search: string): ((text: string) => boolean) | undefined {
  const re = searchRegExp(search);
  if (!re) return undefined;
  return (text) => {
    re.lastIndex = 0;
    return re.test(text);
  };
}

/** The search as a global, case-blind pattern for highlighting; plain text when it isn't a valid regex. */
export function searchRegExp(search: string): RegExp | undefined {
  const trimmed = search.trim();
  if (!trimmed) return undefined;
  try {
    const re = new RegExp(trimmed, "gi");
    // A pattern that matches the empty string would highlight nothing and loop forever.
    if (re.test("")) return new RegExp(escapeRegExp(trimmed), "gi");
    return re;
  } catch {
    return new RegExp(escapeRegExp(trimmed), "gi");
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Text cut where the search matches, so the matches can be marked. */
export function highlightParts(text: string, re: RegExp | undefined): { text: string; match: boolean }[] {
  if (!re) return [{ text, match: false }];
  const parts: { text: string; match: boolean }[] = [];
  let last = 0;
  // matchAll works on a copy of the pattern, so the shared one isn't changed.
  for (const m of text.matchAll(re)) {
    if (m[0] === "") continue;
    if (m.index > last) parts.push({ text: text.slice(last, m.index), match: false });
    parts.push({ text: m[0], match: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), match: false });
  return parts.length ? parts : [{ text, match: false }];
}

/** "14:03:22", with the date when it isn't today (in the browser's time zone, 24-hour). */
export function entryTime(when: string | Date, now = new Date()): string {
  const d = typeof when === "string" ? new Date(when) : when;
  if (Number.isNaN(d.getTime())) return "";
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  return d.toDateString() === now.toDateString() ? time : `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${time}`;
}

/** The time column's text: the browser's local time, or the line's own when it had no zone. */
export function lineTime(line: LogLine, now = new Date()): string {
  if (line.time) return entryTime(line.time, now);
  return line.timeText ?? "";
}

/** Short level names for the badge, so the column stays narrow. */
export const LEVEL_LABEL: Record<LogLevel, string> = {
  error: "ERR",
  warn: "WARN",
  notice: "NOTE",
  info: "INFO",
  debug: "DBG",
};

/** The size in B, KB or MB, for an access line's response size. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** What an access line adds after "GET /path": size, referrer, client. */
export function httpDetails(http: HttpRequestFields): string[] {
  const out: string[] = [];
  if (http.bytes !== undefined) out.push(formatBytes(http.bytes));
  if (http.referrer) out.push(`from ${http.referrer}`);
  if (http.agent) out.push(http.agent);
  return out;
}

/** The lines as written, for copying and downloading. */
export function linesText(lines: readonly LogLine[]): string {
  return lines.map((l) => l.text).join("\n") + (lines.length ? "\n" : "");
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
