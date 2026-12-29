import type { Entry } from "./explorer-contracts";

/** How the file list sorts: by ls's columns. */
export type SortKey = "name" | "size" | "modified" | "owner";

/** Folders first, then the chosen column, as `ls -la` would after sort. */
export function sortEntries(entries: Entry[], key: SortKey, desc: boolean): Entry[] {
  const dir = (e: Entry) => e.kind === "dir" || (e.kind === "link" && e.targetDir);
  const by: Record<SortKey, (a: Entry, b: Entry) => number> = {
    name: (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }),
    size: (a, b) => a.size - b.size,
    modified: (a, b) => a.modified.localeCompare(b.modified),
    owner: (a, b) => a.owner.localeCompare(b.owner),
  };
  return [...entries].sort((a, b) => {
    if (dir(a) !== dir(b)) return dir(a) ? -1 : 1;
    const c = by[key](a, b) || by.name(a, b);
    return desc ? -c : c;
  });
}

/** Log files open in the Logs page's viewer (follow, search, levels). */
export function isLogFile(path: string): boolean {
  return path.startsWith("/var/log/") && !path.endsWith("/");
}

/** The helper's description says text: ASCII, UTF-8, a script, or empty. */
export function looksText(description: string): boolean {
  return /text|script|empty|PEM/i.test(description);
}

/** Minutes:seconds for the View as root timer. */
export function formatLeft(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}
