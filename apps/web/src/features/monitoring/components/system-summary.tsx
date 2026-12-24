import { Server } from "lucide-react";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { formatBytes } from "../monitoring-format";
import { SystemGuide } from "./monitoring-guides";
import { useSystemInfo } from "../monitoring-hooks";

/** What this server is: OS, kernel, hardware, addresses. */
export function SystemSummary() {
  const info = useSystemInfo();

  return (
    <Panel aria-label="System">
      <PanelHeader title="System" icon={<Server className="h-4 w-4" aria-hidden />} />
      <PanelBody>
        {info.isPending ? <LoadingState /> : null}
        {info.isError ? <ErrorState message={info.error.message} /> : null}
        {info.data ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            <Row label="Hostname" value={info.data.hostname} mono />
            <Row label="OS" value={info.data.os} />
            <Row label="Kernel" value={`${info.data.kernel} (${info.data.arch})`} mono />
            <Row label="CPU" value={`${info.data.cpuCount} × ${info.data.cpuModel}`} />
            <Row label="Memory" value={formatBytes(info.data.memoryTotalBytes)} />
            {info.data.virtualization !== "none" && info.data.virtualization !== "unknown" ? (
              <Row label="Virtualisation" value={info.data.virtualization} />
            ) : null}
            <Row label="Booted" value={new Date(info.data.bootedAt).toLocaleString()} />
            <dt className="text-muted-foreground">Addresses</dt>
            <dd className="flex min-w-0 flex-col font-mono text-xs leading-5">
              {info.data.addresses.length === 0 ? "–" : null}
              {info.data.addresses.map((a) => (
                <span key={a.address} className="truncate">
                  {a.address}
                  <span className="ml-2 font-sans text-muted-foreground">{a.isPublic ? "public" : "private"}</span>
                </span>
              ))}
            </dd>
          </dl>
        ) : null}
        <div className="mt-4">
          <SystemGuide />
        </div>
      </PanelBody>
    </Panel>
  );
}

function Row({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={mono ? "min-w-0 truncate font-mono text-xs leading-5" : "min-w-0 truncate"}>{value}</dd>
    </>
  );
}
