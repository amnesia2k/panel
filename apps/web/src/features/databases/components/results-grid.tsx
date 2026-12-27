import { ArrowDown, ArrowUp, Copy } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";
import type { Cell } from "../databases-contracts";
import { cellText, resultToCsv } from "../databases-format";

/** Longer cells are cut on screen; the full value opens on click. */
const CELL_PREVIEW_CHARS = 200;

interface ResultsGridProps {
  columns: string[];
  rows: Cell[][];
  /** [row, column] pairs the API cut at 64 KB. */
  truncated: [number, number][];
  sort?: { column: string; dir: "asc" | "desc" };
  onSort?: (column: string) => void;
}

/** A result or a page of rows, as a table: NULL marked, long values opened on click. */
export function ResultsGrid({ columns, rows, truncated, sort, onSort }: ResultsGridProps) {
  const [open, setOpen] = useState<{ column: string; value: Cell; cut: boolean }>();
  const cut = useMemo(() => new Set(truncated.map(([r, c]) => `${r}:${c}`)), [truncated]);

  if (columns.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex justify-end">
        <Button size="sm" variant="ghost" onClick={() => void navigator.clipboard.writeText(resultToCsv(columns, rows))}>
          <Copy aria-hidden className="h-3.5 w-3.5" />
          Copy as CSV
        </Button>
      </div>
      <div className="max-h-[60vh] overflow-auto rounded-md border border-border">
        <table className="w-full border-collapse text-left font-mono text-xs">
          <thead className="sticky top-0 bg-muted">
            <tr>
              {columns.map((column) => (
                <th key={column} scope="col" className="border-b border-border px-3 py-2 font-semibold whitespace-nowrap">
                  {onSort ? (
                    <button type="button" onClick={() => onSort(column)} className="inline-flex items-center gap-1 hover:underline">
                      {column}
                      {sort?.column === column ? (
                        sort.dir === "asc" ? (
                          <ArrowUp aria-label="ascending" className="h-3 w-3" />
                        ) : (
                          <ArrowDown aria-label="descending" className="h-3 w-3" />
                        )
                      ) : null}
                    </button>
                  ) : (
                    column
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              // Rows have no stable id of their own; a page is replaced whole.
              <tr key={r} className="odd:bg-surface even:bg-background">
                {row.map((value, c) => {
                  const text = cellText(value);
                  const isCut = cut.has(`${r}:${c}`);
                  const long = isCut || text.length > CELL_PREVIEW_CHARS;
                  return (
                    <td key={c} className="max-w-xs border-b border-border px-3 py-1.5 align-top">
                      {long ? (
                        <button
                          type="button"
                          onClick={() => setOpen({ column: columns[c] ?? "", value, cut: isCut })}
                          className="block max-w-full truncate text-left hover:underline"
                        >
                          {text.slice(0, CELL_PREVIEW_CHARS)}…
                        </button>
                      ) : (
                        <span className={cn("block truncate", value === null && "text-muted-foreground italic")}>{text}</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open ? (
        <Dialog
          open
          size="lg"
          onClose={() => setOpen(undefined)}
          title={open.column}
          description={open.cut ? "Cut at 64 KB on screen. Export the result for the whole value." : undefined}
          footer={
            <Button variant="outline" onClick={() => void navigator.clipboard.writeText(cellText(open.value))}>
              <Copy aria-hidden className="h-4 w-4" />
              Copy
            </Button>
          }
        >
          <pre className="max-h-[60vh] overflow-auto rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap break-all">{cellText(open.value)}</pre>
        </Dialog>
      ) : null}
    </div>
  );
}
