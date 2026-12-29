import { File, FileWarning, Folder, Link2, Lock } from "lucide-react";
import { useMemo, useRef, useState, type KeyboardEvent, type UIEvent } from "react";
import { formatBytes } from "@/features/files/format";
import { cn } from "@/lib/cn";
import type { Entry } from "../explorer-contracts";
import { formatPerm, kindLetter } from "../perms";

/** Rows drawn above and below the visible ones, so fast scrolling doesn't flash. */
const OVERSCAN = 12;
/** One row; phones get two lines. */
const ROW_PX = 36;
const PHONE_ROW_PX = 52;
/** Tailwind's md breakpoint. */
const PHONE_QUERY = "(max-width: 767px)";
/**
 * The columns from md up. The name comes right after the icon, with a
 * floor, so a narrow pane scrolls sideways instead of squeezing the name
 * to nothing behind ls's fixed-width columns.
 */
const COLUMNS = "md:grid-cols-[1.5rem_minmax(10rem,1fr)_6.5rem_6rem_6rem_5rem_8.5rem]";

/**
 * Modified time short enough for a column (2026-05-01 14:03), in this
 * browser's time zone like the info panel's times: cutting the UTC string
 * made the two disagree by the zone's offset.
 */
function shortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

interface FileListProps {
  entries: Entry[];
  selected: ReadonlySet<string>;
  onSelect: (names: Set<string>, focus: string) => void;
  onOpen: (entry: Entry) => void;
  onKey: (event: KeyboardEvent<HTMLDivElement>) => void;
  focused: string | undefined;
}

function EntryIcon({ entry }: { entry: Entry }) {
  if (entry.locked) return <Lock aria-label="never shown" className="h-4 w-4 text-danger" />;
  if (entry.kind === "dir") return <Folder aria-hidden className="h-4 w-4 text-signal-strong" />;
  if (entry.kind === "link") return <Link2 aria-hidden className={cn("h-4 w-4", entry.broken ? "text-danger" : "text-muted-foreground")} />;
  if (entry.kind === "other") return <FileWarning aria-hidden className="h-4 w-4 text-amber-strong" />;
  return <File aria-hidden className="h-4 w-4 text-muted-foreground" />;
}

/**
 * The folder as `ls -la` shows it, drawn a screenful at a time so a folder
 * of 100,000 names scrolls as fast as one of ten.
 */
export function FileList({ entries, selected, onSelect, onOpen, onKey, focused }: FileListProps) {
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(600);
  const anchor = useRef<string | undefined>(undefined);
  const phone = useMemo(() => typeof window !== "undefined" && window.matchMedia(PHONE_QUERY).matches, []);
  const rowPx = phone ? PHONE_ROW_PX : ROW_PX;

  const first = Math.max(0, Math.floor(scrollTop / rowPx) - OVERSCAN);
  const last = Math.min(entries.length, Math.ceil((scrollTop + height) / rowPx) + OVERSCAN);
  const visible = entries.slice(first, last);

  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    setScrollTop(e.currentTarget.scrollTop);
    setHeight(e.currentTarget.clientHeight);
  };

  const click = (entry: Entry, index: number, e: React.MouseEvent) => {
    // A phone has no Ctrl or Shift: each tap adds or removes a name, so
    // several can still be chosen for the bulk actions.
    const toggle = e.metaKey || e.ctrlKey || phone;
    const next = new Set(toggle ? selected : []);
    if (e.shiftKey && anchor.current !== undefined) {
      const from = entries.findIndex((x) => x.name === anchor.current);
      const [lo, hi] = from < index ? [from, index] : [index, from];
      for (const x of entries.slice(lo, hi + 1)) next.add(x.name);
    } else if (toggle && selected.has(entry.name)) {
      next.delete(entry.name);
    } else {
      next.add(entry.name);
      anchor.current = entry.name;
    }
    onSelect(next, entry.name);
  };

  return (
    <div
      role="grid"
      aria-label="Files"
      aria-rowcount={entries.length}
      aria-multiselectable
      tabIndex={0}
      onKeyDown={onKey}
      onScroll={onScroll}
      className="relative max-h-[65vh] min-h-48 overflow-auto rounded-md border border-border bg-surface font-mono text-xs focus:outline-2 focus:outline-signal"
    >
      <div className="md:min-w-[48rem]">
      <div
        role="row"
        className={cn(
          "sticky top-0 z-10 hidden gap-2 border-b border-border bg-muted px-2 py-1.5 font-sans text-[11px] font-medium text-muted-foreground uppercase md:grid",
          COLUMNS,
        )}
      >
        <span role="columnheader" />
        <span role="columnheader">Name</span>
        <span role="columnheader">Permissions</span>
        <span role="columnheader">Owner</span>
        <span role="columnheader">Group</span>
        <span role="columnheader" className="text-right">
          Size
        </span>
        <span role="columnheader">Modified</span>
      </div>
      <div style={{ height: entries.length * rowPx, position: "relative" }}>
        {visible.map((entry, i) => {
          const index = first + i;
          const isSelected = selected.has(entry.name);
          return (
            <div
              key={entry.name}
              role="row"
              aria-selected={isSelected}
              aria-rowindex={index + 1}
              onClick={(e) => click(entry, index, e)}
              onDoubleClick={() => onOpen(entry)}
              style={{ position: "absolute", top: index * rowPx, height: rowPx, left: 0, right: 0 }}
              className={cn(
                "cursor-default items-center gap-x-2 px-2 select-none hover:bg-muted",
                "grid grid-cols-[1.5rem_1fr_auto] grid-rows-2 md:grid-rows-1",
                COLUMNS,
                isSelected && "bg-signal-soft hover:bg-signal-soft",
                focused === entry.name && "outline outline-1 -outline-offset-1 outline-signal",
              )}
            >
              <span role="gridcell" className="row-span-2 md:row-span-1">
                <EntryIcon entry={entry} />
              </span>
              <span role="gridcell" className="order-1 col-start-2 row-start-1 min-w-0 truncate md:order-none md:col-start-auto md:row-start-auto">
                <span className={cn(entry.kind === "dir" && "font-semibold")}>{entry.name}</span>
                {entry.kind === "link" ? (
                  <span className={cn("text-muted-foreground", entry.broken && "text-danger")}>
                    {" -> "}
                    {entry.target}
                    {entry.broken ? " (broken)" : ""}
                  </span>
                ) : null}
                {entry.secret ? <Lock aria-label="may hold secrets" className="ml-1 inline h-3 w-3 text-amber-strong" /> : null}
              </span>
              <span role="gridcell" className="order-3 col-start-2 text-muted-foreground md:order-none md:col-start-auto">
                {kindLetter(entry.kind, entry.type)}
                {formatPerm(entry.perm)}
                <span className="md:hidden">
                  {" "}
                  {entry.owner}:{entry.group}
                </span>
              </span>
              <span role="gridcell" className="hidden truncate md:block">
                {entry.owner}
              </span>
              <span role="gridcell" className="hidden truncate md:block">
                {entry.group}
              </span>
              <span role="gridcell" className="order-2 text-right text-muted-foreground md:order-none">
                {entry.kind === "dir" ? "" : formatBytes(entry.size)}
              </span>
              <span role="gridcell" className="hidden text-muted-foreground md:block">
                {shortTime(entry.modified)}
              </span>
            </div>
          );
        })}
      </div>
      </div>
      {entries.length === 0 ? <p className="p-4 font-sans text-sm text-muted-foreground">This folder is empty (or nothing matches the filter).</p> : null}
    </div>
  );
}
