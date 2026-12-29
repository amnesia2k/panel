import { Link } from "@tanstack/react-router";
import { HardDrive } from "lucide-react";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { cn } from "@/lib/cn";
import type { Filesystem } from "../monitoring-contracts";
import { DiskGuide } from "./monitoring-guides";
import { formatBytes, formatPercent, usageLevel, type UsageLevel } from "../monitoring-format";

const BAR_CLASS: Record<UsageLevel, string> = {
  normal: "bg-signal",
  high: "bg-amber",
  critical: "bg-danger",
};

/** Said in words next to the bar, so the level never rests on colour alone. */
const LEVEL_LABEL: Record<UsageLevel, string | undefined> = {
  normal: undefined,
  high: "Getting full",
  critical: "Almost full",
};

const LEVEL_TEXT_CLASS: Record<UsageLevel, string> = {
  normal: "",
  high: "text-amber-strong",
  critical: "text-danger",
};

interface DiskUsageProps {
  filesystems: readonly Filesystem[] | undefined;
}

/** One meter per mounted disk, like `df -h`. */
export function DiskUsage({ filesystems }: DiskUsageProps) {
  return (
    <Panel aria-label="Disk space">
      <PanelHeader title="Disk space" icon={<HardDrive className="h-4 w-4" aria-hidden />} />
      <PanelBody className="flex flex-col gap-4">
        {filesystems?.length === 0 ? <p className="text-sm text-muted-foreground">No local disks found.</p> : null}
        {filesystems?.map((fs) => {
          const level = usageLevel(fs.usedPercent);
          const levelLabel = LEVEL_LABEL[level];
          return (
            <div key={fs.mount} className="flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="truncate font-mono" title={`${fs.device} (${fs.type})`}>
                  {fs.mount}
                </span>
                <span className={cn("shrink-0 tabular-nums", LEVEL_TEXT_CLASS[level])}>
                  {levelLabel ? `${levelLabel} · ` : ""}
                  {formatPercent(fs.usedPercent)}
                </span>
              </div>
              <div
                role="meter"
                aria-label={`${fs.mount} used`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(fs.usedPercent)}
                aria-valuetext={`${formatPercent(fs.usedPercent)} used`}
                className="h-2 overflow-hidden rounded-full bg-muted"
              >
                <div className={cn("h-full rounded-full", BAR_CLASS[level])} style={{ width: `${Math.min(100, fs.usedPercent)}%` }} />
              </div>
              <p className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-muted-foreground">
                <span>
                  {formatBytes(fs.usedBytes)} used · {formatBytes(fs.availableBytes)} free of {formatBytes(fs.totalBytes)}
                </span>
                {/* Files › Folder sizes answers "what is filling it?" */}
                <Link to="/files" search={{ path: fs.mount, sizes: 1 }} className="hover:text-foreground hover:underline">
                  See what uses it
                </Link>
              </p>
            </div>
          );
        })}
        <DiskGuide />
      </PanelBody>
    </Panel>
  );
}
