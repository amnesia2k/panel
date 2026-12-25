import { Link } from "@tanstack/react-router";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { useMemo, useState } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { LogView } from "@/components/logs/log-view";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatBytes } from "@/features/monitoring/monitoring-format";
import { parseLogText } from "@/lib/logs/parse-log-line";
import type { ServiceDetail } from "../services-contracts";
import { enabledLabel, serviceStateLabel, serviceTone, shortName } from "../services-format";
import { useService } from "../services-hooks";
import { ServiceActions } from "./service-actions";
import { ServiceGuide } from "./services-guide";

const LINE_OPTIONS = [100, 300, 1000].map((n) => ({ value: String(n), label: String(n) }));

/** One service: its state, its buttons and its newest journal lines. */
export function ServiceDetailPage({ name }: { name: string }) {
  const [lines, setLines] = useState(100);
  const service = useService(name, lines);
  const journal = service.data?.journal;
  const logLines = useMemo(() => parseLogText(journal?.trim() ?? ""), [journal]);
  const back = (
    <Link to="/services" className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground">
      <ArrowLeft aria-hidden className="h-4 w-4" />
      Services
    </Link>
  );

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <PageHeader
        eyebrow={back}
        title={
          <span className="flex flex-wrap items-center gap-3">
            <span className="font-mono">{shortName(name)}</span>
            {service.data ? <StatusBadge tone={serviceTone(service.data.unit)}>{serviceStateLabel(service.data.unit)}</StatusBadge> : null}
          </span>
        }
        description={service.data?.unit.description}
        help={<ServiceGuide name={name} />}
      />
      {service.isPending ? <LoadingState /> : null}
      {service.isError ? <ErrorState message={service.error.message} /> : null}
      {service.data ? (
        <>
          <Panel>
            <PanelHeader title="Status" />
            <PanelBody className="flex flex-col gap-4">
              <Facts detail={service.data} />
              <ServiceActions unit={service.data.unit} />
            </PanelBody>
          </Panel>
          <Panel>
            <PanelHeader title="Log" />
            <PanelBody>
              <LogView
                lines={logLines}
                downloadName={`${shortName(name)}.log`}
                emptyText="No log lines yet."
                heightClass="max-h-[32rem]"
                summary={`Last ${logLines.length} lines`}
                aria-label={`Log of ${name}`}
                toolbar={
                  <>
                    <Select
                      size="sm"
                      className="w-24"
                      aria-label="How many log lines"
                      value={String(lines)}
                      options={LINE_OPTIONS}
                      onChange={(choice) => setLines(Number(choice))}
                    />
                    <Button variant="outline" size="sm" onClick={() => void service.refetch()} isPending={service.isFetching} pendingLabel="Loading…">
                      <RefreshCw aria-hidden className="h-3.5 w-3.5" />
                      Refresh
                    </Button>
                  </>
                }
              />
            </PanelBody>
          </Panel>
        </>
      ) : null}
    </div>
  );
}

function Facts({ detail }: { detail: ServiceDetail }) {
  const rows: [string, string][] = [["At boot", enabledLabel(detail.unit.enabled)]];
  if (detail.since) rows.push([detail.unit.active === "active" ? "Running since" : "Since", detail.since]);
  if (detail.mainPid) rows.push(["Process ID", String(detail.mainPid)]);
  if (detail.memoryBytes !== undefined) rows.push(["Memory", formatBytes(detail.memoryBytes)]);
  if (detail.fragmentPath) rows.push(["Unit file", detail.fragmentPath]);
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 font-mono break-all">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
