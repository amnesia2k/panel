import { RefreshCw } from "lucide-react";
import { useEffect } from "react";
import { formatPanelVersion } from "@/lib/panel-version";
import { useHealth } from "../health-hooks";
import { isStalePage, pageVersion, rememberPageVersion } from "../page-version";

/**
 * Shown once the server runs a different panel version than this tab
 * loaded: after an update the tab still has the old screens (a new
 * dropdown didn't appear until a manual reload), so offer the reload.
 * /health is already polled every few seconds, so this costs nothing.
 */
export function StalePageBar() {
  const health = useHealth();
  const running = health.data?.version;

  useEffect(() => rememberPageVersion(running), [running]);

  if (!isStalePage(pageVersion(), running) || !running) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 border-b border-border bg-signal-soft px-4 py-2.5 text-sm md:px-6">
      <RefreshCw aria-hidden className="h-4 w-4 shrink-0 text-signal-strong" />
      <p className="min-w-0 flex-1">
        Panel was updated to <span className="font-mono">{formatPanelVersion(running)}</span>. Reload to get the new screens; this tab
        still has the old ones.
      </p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="inline-flex h-8 items-center rounded-md bg-signal-strong px-3 font-medium text-on-signal hover:opacity-90"
      >
        Reload
      </button>
    </div>
  );
}
