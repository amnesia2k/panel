import { useMemo } from "react";
import { cn } from "@/lib/cn";
import { diffLines, type DiffLineKind } from "../line-diff";

const LINE_CLASS: Record<DiffLineKind, string> = {
  same: "text-muted-foreground",
  added: "bg-signal-soft text-signal-strong",
  removed: "bg-danger-soft text-danger",
};

const LINE_MARK: Record<DiffLineKind, string> = { same: " ", added: "+", removed: "-" };
const LINE_LABEL: Record<DiffLineKind, string> = { same: "", added: "Added: ", removed: "Removed: " };

interface FileDiffProps {
  before: string | undefined;
  after: string;
}

/** The new file, with lines that change marked + and -. A new file is all +. */
export function FileDiff({ before, after }: FileDiffProps) {
  const lines = useMemo(() => diffLines(before ?? "", after), [before, after]);
  return (
    <pre className="max-h-96 overflow-auto rounded-md border border-border bg-background py-2 font-mono text-xs leading-5">
      {lines.map((line, index) => (
        <div key={index} className={cn("whitespace-pre px-3", LINE_CLASS[line.kind])}>
          <span aria-hidden className="mr-3 select-none">
            {LINE_MARK[line.kind]}
          </span>
          <span className="sr-only">{LINE_LABEL[line.kind]}</span>
          {line.text || " "}
        </div>
      ))}
    </pre>
  );
}
