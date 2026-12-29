import { Link } from "@tanstack/react-router";
import { Bell, BellOff } from "lucide-react";
import { useState } from "react";
import { Command } from "@/components/help/help-guide";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { StatusBadge } from "@/components/ui/status-badge";
import { useAlerts, useDeleteRule, useSaveRule } from "@/features/alerts/alerts-hooks";
import { cn } from "@/lib/cn";
import type { EngineOverview } from "../database-health-contracts";
import { connectionsShare, formatAge, formatFigure, formatSize } from "../database-health-format";
import { useEngineOverview } from "../database-health-hooks";
import type { Connection } from "../databases-contracts";
import { OverviewGuide } from "./health-guides";

const ROLE_TONE = { primary: "healthy", replica: "attention", standalone: "neutral", unknown: "neutral" } as const;
const ROLE_LABEL = { primary: "Primary", replica: "Replica", standalone: "Not replicated", unknown: "Unknown" } as const;

/** Version, uptime, connections, the key health numbers, sizes and replication. */
export function OverviewTab({ connection, isAdmin }: { connection: Connection; isAdmin: boolean }) {
  const overview = useEngineOverview(connection.id);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <OverviewGuide model={connection.model} />
        {isAdmin && connection.engine !== "sqlite" ? <AlertToggle connection={connection} /> : null}
      </div>
      {overview.isPending ? <LoadingState label="Asking the database…" /> : null}
      {overview.isError ? <ErrorState message={overview.error.message} /> : null}
      {overview.data ? <OverviewBody data={overview.data} model={connection.model} /> : null}
    </div>
  );
}

function OverviewBody({ data, model }: { data: EngineOverview; model: Connection["model"] }) {
  const share = data.connections ? connectionsShare(data.connections.used, data.connections.max) : undefined;
  const counts = data.databases.some((d) => d.items !== undefined && d.items !== null);
  return (
    <>
      {data.update ? <UpdateNotice update={data.update} /> : null}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Fact label="Version" value={data.version} />
        <Fact label="Up for" value={data.uptimeSeconds === null ? "—" : formatAge(data.uptimeSeconds)} />
        {data.connections ? (
          <Fact
            label="Connections"
            value={`${data.connections.used}${data.connections.max === null ? "" : ` of ${data.connections.max}`}`}
            detail={share?.percent !== null && share?.percent !== undefined ? `${share.percent}% of the limit` : undefined}
            warn={share?.warn}
          />
        ) : null}
        <Fact
          label="Replication"
          value={<StatusBadge tone={ROLE_TONE[data.replication.role]}>{ROLE_LABEL[data.replication.role]}</StatusBadge>}
          detail={data.replication.detail}
        />
      </div>
      {data.health.length > 0 ? (
        <Panel>
          <PanelHeader title="Health" />
          <PanelBody>
            <dl className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {data.health.map((figure) => (
                <div key={figure.label} className="flex flex-col gap-1">
                  <dt className="text-xs text-muted-foreground">{figure.label}</dt>
                  <dd className={cn("font-mono text-lg", figure.warn ? "text-amber-strong" : "text-foreground")}>
                    {formatFigure(figure)}
                  </dd>
                  <dd className="text-xs text-muted-foreground">{figure.hint}</dd>
                </div>
              ))}
            </dl>
          </PanelBody>
        </Panel>
      ) : null}
      {data.replication.replicas.length > 0 ? (
        <Panel>
          <PanelHeader title="Replicas" />
          <PanelBody>
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="py-1 pr-3 font-normal">Name</th>
                  <th className="py-1 pr-3 font-normal">State</th>
                  <th className="py-1 font-normal">Behind</th>
                </tr>
              </thead>
              <tbody>
                {data.replication.replicas.map((r) => (
                  <tr key={r.name} className="border-t border-border">
                    <td className="py-1.5 pr-3 font-mono text-xs">{r.name}</td>
                    <td className="py-1.5 pr-3">{r.state}</td>
                    <td className="py-1.5">{r.lagSeconds === null ? "—" : formatAge(r.lagSeconds)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </PanelBody>
        </Panel>
      ) : null}
      <Panel>
        <PanelHeader title={counts ? (model === "key-value" ? "Keys per database" : "Items") : "Size per database"} />
        <PanelBody>
          {data.databases.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {model === "key-value" ? "No keys yet, or this login can't count them." : "No databases this login can see."}
            </p>
          ) : (
            <table className="w-full text-sm">
              <tbody>
                {data.databases.map((d) => (
                  <tr key={d.name} className="border-t border-border first:border-t-0">
                    <td className="py-1.5 pr-3 font-mono text-xs">{d.name}</td>
                    {counts ? (
                      <td className="py-1.5 pr-3 text-right font-mono text-xs">
                        {d.items === null || d.items === undefined ? "—" : `${d.items.toLocaleString("en-US")} ${model === "key-value" ? "keys" : "items"}`}
                      </td>
                    ) : null}
                    {d.bytes !== null || !counts ? (
                      <td className="py-1.5 text-right font-mono text-xs">{formatSize(d.bytes)}</td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </PanelBody>
      </Panel>
      {data.notes.length > 0 ? (
        <ul className="flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground">
          {data.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

/** A newer package of an engine the panel installed, with the command that installs it. */
function UpdateNotice({ update }: { update: NonNullable<EngineOverview["update"]> }) {
  return (
    <Panel className="flex flex-col gap-2 px-4 py-3">
      <p className="text-sm font-medium text-foreground">
        A newer {update.sameMajor ? "minor version" : "version"} is packaged: {update.candidate}
      </p>
      <p className="text-xs text-muted-foreground">
        {update.package} {update.installed} is installed. {update.sameMajor
          ? "It stays on the same major version, so it is a bug-fix or security update."
          : "It is a new major version: read the engine's upgrade notes before installing it."}{" "}
        Installing it restarts the database, so every app using it disconnects for a moment.
      </p>
      <Command text={`sudo apt-get install --only-upgrade ${update.package}`} />
    </Panel>
  );
}

function Fact({ label, value, detail, warn }: { label: string; value: React.ReactNode; detail?: string; warn?: boolean }) {
  return (
    <Panel className="px-4 py-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className={cn("mt-1 text-sm font-medium", warn ? "text-amber-strong" : "text-foreground")}>{value}</div>
      {detail ? <p className="mt-1 text-xs text-muted-foreground">{detail}</p> : null}
    </Panel>
  );
}

/**
 * "Alert me when it stops answering": a database_down rule aimed at this
 * connection, made or removed from here so nobody has to copy its id.
 */
function AlertToggle({ connection }: { connection: Connection }) {
  const alerts = useAlerts();
  const save = useSaveRule();
  const remove = useDeleteRule();
  const [error, setError] = useState<string>();
  const rule = alerts.data?.rules.find((r) => r.kind === "database_down" && r.target === connection.id);
  const watchedByAll = alerts.data?.rules.some((r) => r.kind === "database_down" && r.target === "" && r.enabled);

  if (alerts.isPending || alerts.isError) return null;
  const toggle = () => {
    setError(undefined);
    const done = { onError: (e: Error) => setError(e.message) };
    if (rule) remove.mutate(rule.id, done);
    else
      save.mutate(
        { rule: { kind: "database_down", name: `Database "${connection.name}" stops answering`, target: connection.id, enabled: true } },
        done,
      );
  };
  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        size="sm"
        variant="outline"
        isPending={save.isPending || remove.isPending}
        pendingLabel="Saving…"
        onClick={toggle}
        disabled={watchedByAll && !rule}
      >
        {rule ? <BellOff aria-hidden className="h-4 w-4" /> : <Bell aria-hidden className="h-4 w-4" />}
        {rule ? "Stop alerting" : "Alert me if it stops answering"}
      </Button>
      <span className="text-xs text-muted-foreground">
        {watchedByAll && !rule ? (
          <>Already watched by a rule for every database.</>
        ) : rule ? (
          <>Tried every 5 minutes; alerts after two failures in a row.</>
        ) : (
          <>
            Sent to your{" "}
            <Link to="/alerts" className="underline">
              alert channels
            </Link>
            .
          </>
        )}
      </span>
      {error ? <InlineError>{error}</InlineError> : null}
    </div>
  );
}
