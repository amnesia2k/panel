import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useState } from "react";

interface TerminalSearchBarProps {
  onFind: (query: string, backwards: boolean) => void;
  onClose: () => void;
}

/** Ctrl+Shift+F: find text in the terminal's output and scrollback. */
export function TerminalSearchBar({ onFind, onClose }: TerminalSearchBarProps) {
  const [query, setQuery] = useState("");
  const find = (backwards: boolean) => {
    if (query !== "") onFind(query, backwards);
  };
  return (
    <div className="flex shrink-0 items-center gap-1 border-b border-border bg-surface px-2 py-1">
      <input
        autoFocus
        aria-label="Find in the terminal"
        placeholder="Find"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") find(event.shiftKey);
          if (event.key === "Escape") onClose();
        }}
        className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-sm"
      />
      <button type="button" aria-label="Previous match" onClick={() => find(true)} className="rounded-md p-1.5 hover:bg-muted">
        <ChevronUp aria-hidden className="h-4 w-4" />
      </button>
      <button type="button" aria-label="Next match" onClick={() => find(false)} className="rounded-md p-1.5 hover:bg-muted">
        <ChevronDown aria-hidden className="h-4 w-4" />
      </button>
      <button type="button" aria-label="Close search" onClick={onClose} className="rounded-md p-1.5 hover:bg-muted">
        <X aria-hidden className="h-4 w-4" />
      </button>
    </div>
  );
}
