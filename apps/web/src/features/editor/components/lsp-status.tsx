import { useState } from "react";
import { cn } from "@/lib/cn";
import type { LspServer } from "../lsp/lsp-api";
import type { LspState } from "../lsp/lsp-client";

const NAMES: Record<LspServer, string> = { typescript: "TypeScript", eslint: "ESLint" };

export type LspStates = Partial<Record<LspServer, LspState>>;

function label(state: LspState | undefined): string {
  if (!state || state.status === "starting") return "starting…";
  return state.status === "running" ? "on" : "off";
}

/**
 * The language servers' state beside the editor's buttons. "Off" is a
 * normal answer (no node_modules, too many running, idle); clicking shows
 * why and offers to start them again.
 */
export function LspStatus({ states, onRestart }: { states: LspStates; onRestart: () => void }) {
  const [open, setOpen] = useState(false);
  const servers = Object.keys(NAMES) as LspServer[];
  const offs = servers.flatMap((s) => {
    const state = states[s];
    return state?.status === "off" ? [{ server: s, reason: state.reason }] : [];
  });
  return (
    <div className="relative">
      <button
        type="button"
        className="flex items-center gap-2 rounded px-1.5 py-1 text-xs text-muted-foreground hover:bg-muted"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title="The project's own language servers"
      >
        {servers.map((s) => (
          <span key={s} className="flex items-center gap-1">
            <span
              aria-hidden
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                states[s]?.status === "running" ? "bg-signal" : states[s]?.status === "off" ? "bg-muted-foreground/50" : "bg-amber",
              )}
            />
            {NAMES[s]} {label(states[s])}
          </span>
        ))}
      </button>
      {open ? (
        <div className="absolute right-0 z-20 mt-1 w-80 rounded-md border border-border bg-surface p-3 text-xs shadow-lg">
          {offs.length === 0 ? (
            <p>The project's own TypeScript and ESLint are checking the open files. Squiggles and suggestions come from them.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {offs.map((o) => (
                <li key={o.server}>
                  <span className="font-medium">{NAMES[o.server]} is off.</span> {o.reason}
                </li>
              ))}
            </ul>
          )}
          {offs.length > 0 ? (
            <button
              type="button"
              className="mt-3 rounded border border-border px-2 py-1 hover:bg-muted"
              onClick={() => {
                setOpen(false);
                onRestart();
              }}
            >
              Turn on again
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
