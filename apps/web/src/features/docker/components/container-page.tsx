import { Link } from "@tanstack/react-router";
import { ArrowLeft, Pause, Play, RefreshCw } from "lucide-react";
import { useMemo, useState } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { LogView } from "@/components/logs/log-view";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { StatusBadge } from "@/components/ui/status-badge";
import { parseLogText } from "@/lib/logs/parse-log-line";
import type { DockerContainer } from "../docker-contracts";
import { containerStateLabel, containerTone, formatPort } from "../docker-format";
import { useContainerLogs, useDocker } from "../docker-hooks";
import { DockerGuide } from "./docker-guide";

const LINE_OPTIONS = [100, 300, 1000, 5000].map((n) => ({ value: String(n), label: String(n) }));

/**
 * One container's page: what it is and its newest output. Its own page rather
 * than a dialog, so the log has the whole width and the address can be kept
 * open in a tab or shared.
 */
export function ContainerPage({ id }: { id: string }) {
  const [lines, setLines] = useState(300);
  const [follow, setFollow] = useState(false);
  const docker = useDocker();
  const container = docker.data?.containers.find((c) => c.id === id || c.id.startsWith(id));
  const name = container ? (container.service ?? container.name) : id.slice(0, 12);
  const logs = useContainerLogs(id, lines, follow);
  const text = logs.data;
  const logLines = useMemo(() => parseLogText(text?.trim() ?? "", "docker"), [text]);
  const back = (
    <Link to="/docker" className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground">
      <ArrowLeft aria-hidden className="h-4 w-4" />
      Docker
    </Link>
  );

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6">
      <PageHeader
        eyebrow={back}
        title={
          <span className="flex flex-wrap items-center gap-3">
            <span className="font-mono">{name}</span>
            {container ? <StatusBadge tone={containerTone(container)}>{containerStateLabel(container)}</StatusBadge> : null}
          </span>
        }
        description={container?.image}
        help={<DockerGuide />}
      />
      {container ? <ContainerFacts container={container} /> : null}
      <Panel>
        <PanelHeader title="Log" />
        <PanelBody className="flex flex-col gap-3">
          {logs.isPending ? <LoadingState /> : null}
          {logs.isError ? <ErrorState message={logs.error.message} /> : null}
          {logs.data !== undefined ? (
            <LogView
              lines={logLines}
              downloadName={`${name}.log`}
              following={follow}
              emptyText="No output yet."
              heightClass="max-h-[70vh]"
              summary={`Last ${logLines.length} lines, newest at the bottom, in your time zone`}
              aria-label={`Logs of ${name}`}
              toolbar={
                <>
                  <Select size="sm" className="w-24" aria-label="How many log lines" value={String(lines)} options={LINE_OPTIONS} onChange={(v) => setLines(Number(v))} />
                  <Button variant={follow ? "primary" : "outline"} size="sm" aria-pressed={follow} onClick={() => setFollow((on) => !on)}>
                    {follow ? <Pause aria-hidden className="h-3.5 w-3.5" /> : <Play aria-hidden className="h-3.5 w-3.5" />}
                    {follow ? "Following" : "Follow"}
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => void logs.refetch()} isPending={logs.isFetching && !follow} pendingLabel="Loading…">
                    <RefreshCw aria-hidden className="h-3.5 w-3.5" />
                    Refresh
                  </Button>
                </>
              }
            />
          ) : null}
        </PanelBody>
      </Panel>
    </div>
  );
}

function ContainerFacts({ container }: { container: DockerContainer }) {
  const facts: [string, string][] = [
    ["Status", container.status],
    ["Image", container.image],
  ];
  if (container.service && container.service !== container.name) facts.push(["Container", container.name]);
  if (container.project) facts.push(["Compose project", container.project]);
  if (container.ports.length > 0) facts.push(["Ports", container.ports.map(formatPort).join(", ")]);
  return (
    <Panel>
      <PanelHeader title="Container" />
      <PanelBody>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
          {facts.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0 break-all font-mono">{value}</dd>
            </div>
          ))}
        </dl>
      </PanelBody>
    </Panel>
  );
}
