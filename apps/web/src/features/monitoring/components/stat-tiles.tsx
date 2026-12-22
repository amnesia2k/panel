import { Activity, Clock, Cpu, Gauge, HardDrive, MemoryStick, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Panel } from "@/components/ui/panel";
import { cn } from "@/lib/cn";
import { formatUptime } from "@/features/health/health-format";
import type { MetricSnapshot } from "../monitoring-contracts";
import { formatBytes, formatLoad, formatPercent, usageLevel, type UsageLevel } from "../monitoring-format";
import { primaryFilesystem } from "../monitoring-storage";

/** Said in words, so a filling disk never rests on colour alone. */
const STORAGE_LEVEL: Record<UsageLevel, { label?: string; className?: string }> = {
  normal: {},
  high: { label: "Getting full", className: "text-amber-strong" },
  critical: { label: "Almost full", className: "text-danger" },
};

interface StatTileProps {
  label: string;
  icon: LucideIcon;
  value: ReactNode;
  detail?: ReactNode;
  valueClassName?: string;
}

function StatTile({ label, icon: Icon, value, detail, valueClassName }: StatTileProps) {
  return (
    <Panel className="flex flex-col gap-1 px-4 py-3">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>{label}</span>
        <Icon className="h-3.5 w-3.5" aria-hidden />
      </div>
      <p className={cn("font-display text-2xl font-semibold tabular-nums", valueClassName)}>{value}</p>
      {detail ? <p className="truncate text-xs text-muted-foreground">{detail}</p> : null}
    </Panel>
  );
}

interface StatTilesProps {
  snapshot: MetricSnapshot | undefined;
}

/** The headline numbers, right now. */
export function StatTiles({ snapshot }: StatTilesProps) {
  const memory = snapshot?.memory;
  const memoryPercent = memory && memory.totalBytes > 0 ? (memory.usedBytes / memory.totalBytes) * 100 : undefined;
  const swapUsed = memory && memory.swapTotalBytes > 0;
  const storage = snapshot ? primaryFilesystem(snapshot.filesystems) : undefined;
  const storageLevel = STORAGE_LEVEL[usageLevel(storage?.usedPercent ?? 0)];

  return (
    <div className="grid grid-cols-2 gap-4 md:grid-cols-3 2xl:grid-cols-6">
      <StatTile
        label="CPU"
        icon={Cpu}
        value={snapshot ? formatPercent(snapshot.cpu.percent) : "–"}
        detail={snapshot ? `${snapshot.cpu.cores.length} cores · I/O wait ${formatPercent(snapshot.cpu.iowaitPercent)}` : undefined}
      />
      <StatTile
        label="Memory"
        icon={MemoryStick}
        value={memoryPercent === undefined ? "–" : formatPercent(memoryPercent)}
        detail={memory ? `${formatBytes(memory.usedBytes)} of ${formatBytes(memory.totalBytes)}` : undefined}
      />
      <StatTile
        label="Storage"
        icon={HardDrive}
        value={storage ? formatPercent(storage.usedPercent) : "–"}
        valueClassName={storageLevel.className}
        detail={
          storage
            ? `${storageLevel.label ? `${storageLevel.label} · ` : ""}${formatBytes(storage.usedBytes)} of ${formatBytes(storage.totalBytes)} on ${storage.mount}`
            : snapshot
              ? "No local disks found"
              : undefined
        }
      />
      <StatTile
        label="Swap"
        icon={Activity}
        value={memory ? (swapUsed ? formatBytes(memory.swapUsedBytes) : "None") : "–"}
        detail={memory && swapUsed ? `of ${formatBytes(memory.swapTotalBytes)}` : memory ? "No swap configured" : undefined}
      />
      <StatTile
        label="Load"
        icon={Gauge}
        value={snapshot ? formatLoad(snapshot.load.one) : "–"}
        detail={snapshot ? `5 min ${formatLoad(snapshot.load.five)} · 15 min ${formatLoad(snapshot.load.fifteen)}` : undefined}
      />
      <StatTile label="Uptime" icon={Clock} value={snapshot ? formatUptime(snapshot.uptimeSeconds) : "–"} />
    </div>
  );
}
