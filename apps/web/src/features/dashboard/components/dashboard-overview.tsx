import { Panel, PanelBody } from "@/components/ui/panel";
import { HealthPanels } from "@/features/health/components/health-panels";
import { DiskUsage } from "@/features/monitoring/components/disk-usage";
import { MetricCharts } from "@/features/monitoring/components/metric-charts";
import { ProcessTable } from "@/features/monitoring/components/process-table";
import { RebootNotice } from "@/features/monitoring/components/reboot-notice";
import { SshActivity } from "@/features/monitoring/components/ssh-activity";
import { StatTiles } from "@/features/monitoring/components/stat-tiles";
import { SystemSummary } from "@/features/monitoring/components/system-summary";
import { UsageGuide } from "@/features/monitoring/components/monitoring-guides";
import { useLiveMetrics } from "@/features/monitoring/monitoring-hooks";

/** The dashboard: the server's numbers now and over time, and the panel's own health. */
export function DashboardOverview() {
  const live = useLiveMetrics();

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Dashboard</h1>
        <p className="text-sm text-muted-foreground">Your server's health at a glance.</p>
      </div>

      <RebootNotice />

      {live.available === false ? (
        <Panel aria-label="Monitoring unavailable">
          <PanelBody className="pt-5">
            <p className="text-sm text-muted-foreground">
              The panel can't read this machine's metrics: monitoring needs a Linux server with /proc.
            </p>
          </PanelBody>
        </Panel>
      ) : (
        <>
          <StatTiles snapshot={live.latest} />
          <MetricCharts live={live} />
          <UsageGuide />
          <div className="grid gap-4 lg:grid-cols-2">
            <DiskUsage filesystems={live.latest?.filesystems} />
            <SystemSummary />
          </div>
          <ProcessTable />
          <SshActivity />
        </>
      )}

      <HealthPanels />
    </div>
  );
}
