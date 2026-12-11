import { Cpu, HardDrive, MemoryStick, Network, type LucideIcon } from "lucide-react";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { HealthPanels } from "@/features/health/components/health-panels";

interface MetricPlaceholder {
  title: string;
  icon: LucideIcon;
}

const METRICS: readonly MetricPlaceholder[] = [
  { title: "CPU", icon: Cpu },
  { title: "Memory", icon: MemoryStick },
  { title: "Disk", icon: HardDrive },
  { title: "Network", icon: Network },
];

/** The dashboard: panel health now, live metrics from phase 2. */
export function DashboardOverview() {
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Dashboard</h1>
        <p className="text-sm text-muted-foreground">Your server's health at a glance.</p>
      </div>

      <HealthPanels />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {METRICS.map(({ title, icon: Icon }) => (
          <Panel key={title} className="border-dashed">
            <PanelHeader title={title} icon={<Icon className="h-4 w-4" aria-hidden />} />
            <PanelBody>
              <p className="text-sm text-muted-foreground">Live charts arrive in phase 2.</p>
            </PanelBody>
          </Panel>
        ))}
      </div>
    </div>
  );
}
