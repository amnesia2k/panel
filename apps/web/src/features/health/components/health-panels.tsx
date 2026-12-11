import { Activity, ShieldCheck } from "lucide-react";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatUptime } from "../health-format";
import { useHealth } from "../health-hooks";

/** Two panels: is the API up, and can it reach the root helper. */
export function HealthPanels() {
  const health = useHealth();

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Panel aria-label="Panel API">
        <PanelHeader title="Panel API" icon={<Activity className="h-4 w-4" aria-hidden />} />
        <PanelBody>
          {health.isPending ? <LoadingState label="Checking…" /> : null}
          {health.isError ? <ErrorState message={health.error.message} /> : null}
          {health.data ? (
            <div className="flex items-center gap-3">
              <StatusBadge tone="healthy">Online</StatusBadge>
              <span className="font-mono text-xs text-muted-foreground">v{health.data.version}</span>
            </div>
          ) : null}
        </PanelBody>
      </Panel>

      <Panel aria-label="Privileged helper">
        <PanelHeader title="Privileged helper" icon={<ShieldCheck className="h-4 w-4" aria-hidden />} />
        <PanelBody>
          {health.isPending ? <LoadingState label="Checking…" /> : null}
          {health.data?.helper.reachable === true ? (
            <div className="flex items-center gap-3">
              <StatusBadge tone="healthy">Connected</StatusBadge>
              <span className="font-mono text-xs text-muted-foreground">
                v{health.data.helper.version} · up {formatUptime(health.data.helper.uptimeSeconds)}
              </span>
            </div>
          ) : null}
          {health.data?.helper.reachable === false ? (
            <div className="flex flex-col gap-1.5">
              <StatusBadge tone="attention" className="self-start">
                Not connected
              </StatusBadge>
              <span className="break-all font-mono text-xs text-muted-foreground">{health.data.helper.error}</span>
            </div>
          ) : null}
        </PanelBody>
      </Panel>
    </div>
  );
}
