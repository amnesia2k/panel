import { ListTree } from "lucide-react";
import { useState } from "react";
import { Panel, PanelBody } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { cn } from "@/lib/cn";
import { PROCESS_SORTS, type ProcessSort } from "../monitoring-contracts";
import { formatBytes, formatPercent } from "../monitoring-format";
import { ProcessGuide } from "./monitoring-guides";
import { useProcesses } from "../monitoring-hooks";

const SORT_LABELS: Record<ProcessSort, string> = { cpu: "CPU", memory: "Memory" };

/** The busiest processes, like the top of `top`. Read-only in this phase. */
export function ProcessTable() {
  const [sort, setSort] = useState<ProcessSort>("cpu");
  const processes = useProcesses(sort);

  return (
    <Panel aria-label="Processes">
      <header className="flex flex-wrap items-center justify-between gap-3 px-5 pt-4">
        <h2 className="flex items-center gap-2 font-sans text-sm font-medium tracking-normal text-muted-foreground">
          <ListTree className="h-4 w-4" aria-hidden />
          Processes
          {processes.data ? <span className="font-normal">({processes.data.total} running)</span> : null}
        </h2>
        <div role="group" aria-label="Sort processes by" className="flex rounded-md border border-border p-0.5">
          {PROCESS_SORTS.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={sort === option}
              onClick={() => setSort(option)}
              className={cn(
                "rounded px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground",
                sort === option && "bg-muted text-foreground",
              )}
            >
              {SORT_LABELS[option]}
            </button>
          ))}
        </div>
      </header>
      <PanelBody className="pt-3">
        {processes.isPending ? <LoadingState label="Reading processes…" /> : null}
        {processes.isError ? <ErrorState message={processes.error.message} /> : null}
        {processes.data?.restricted ? (
          <p className="mb-3 text-xs text-muted-foreground">
            /proc is mounted with hidepid, so processes of other users may be missing.
          </p>
        ) : null}
        {processes.data ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-xs text-muted-foreground">
                <tr className="text-left">
                  {/* PID and user fold under the name on phones, so nothing scrolls sideways. */}
                  <th scope="col" className="hidden py-1.5 pr-3 font-medium sm:table-cell">PID</th>
                  <th scope="col" className="py-1.5 pr-3 font-medium">Name</th>
                  <th scope="col" className="hidden py-1.5 pr-3 font-medium sm:table-cell">User</th>
                  <th scope="col" className="py-1.5 pr-3 text-right font-medium">CPU</th>
                  <th scope="col" className="py-1.5 text-right font-medium">Memory</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {processes.data.processes.map((p) => (
                  <tr key={p.pid} className="border-t border-border">
                    <td className="hidden py-1.5 pr-3 font-mono text-xs text-muted-foreground sm:table-cell">{p.pid}</td>
                    <td className="max-w-[10rem] py-1.5 pr-3 font-mono text-xs sm:max-w-[16rem]" title={p.command}>
                      <span className="block truncate">{p.name}</span>
                      <span className="block truncate font-sans text-muted-foreground sm:hidden">
                        {p.user} · {p.pid}
                      </span>
                    </td>
                    <td className="hidden py-1.5 pr-3 text-xs sm:table-cell">{p.user}</td>
                    <td className="py-1.5 pr-3 text-right font-mono text-xs">{formatPercent(p.cpuPercent)}</td>
                    <td className="py-1.5 text-right font-mono text-xs">
                      {formatBytes(p.memoryBytes)}
                      <span className="ml-1.5 hidden text-muted-foreground sm:inline">{formatPercent(p.memoryPercent)}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <div className="mt-4">
          <ProcessGuide />
        </div>
      </PanelBody>
    </Panel>
  );
}
