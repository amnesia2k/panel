import { Link } from "@tanstack/react-router";
import { Globe, ScrollText } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { StatusBadge } from "@/components/ui/status-badge";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { useWithPassword } from "@/features/auth/use-with-password";
import { formatBytes } from "@/features/monitoring/monitoring-format";
import type { ContainerAction, DockerContainer } from "../docker-contracts";
import { containerStateLabel, containerTone, firstPublicPort, formatPort } from "../docker-format";
import { useControlContainer } from "../docker-hooks";
import { ContainerLogsDialog } from "./container-logs-dialog";
import type { ContainerUsage } from "./use-container-stats";

const LABEL: Record<ContainerAction, string> = { start: "Start", stop: "Stop", restart: "Restart", remove: "Remove" };

/** One container: state, image, ports, live usage and (for admins) its buttons. */
export function ContainerRow({ container, usage, isAdmin }: { container: DockerContainer; usage?: ContainerUsage; isAdmin: boolean }) {
  const running = container.state === "running" || container.state === "restarting";
  const port = firstPublicPort(container);
  return (
    <div className="flex flex-col gap-3 px-5 py-3 lg:flex-row lg:items-center lg:gap-4">
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-sm font-medium">{container.service ?? container.name}</span>
          <StatusBadge tone={containerTone(container)}>{containerStateLabel(container)}</StatusBadge>
        </p>
        <p className="truncate text-xs text-muted-foreground" title={container.image}>
          {container.image} · {container.status}
          {container.service && container.service !== container.name ? ` · ${container.name}` : ""}
        </p>
        {container.ports.length > 0 ? (
          <p className="mt-0.5 font-mono text-xs text-muted-foreground">{container.ports.map(formatPort).join(", ")}</p>
        ) : null}
      </div>
      {running ? (
        <dl className="flex shrink-0 gap-4 font-mono text-xs lg:w-44 lg:justify-end">
          <div>
            <dt className="sr-only">CPU</dt>
            <dd>CPU {usage?.cpu === undefined ? "…" : `${usage.cpu.toFixed(1)}%`}</dd>
          </div>
          <div>
            <dt className="sr-only">Memory</dt>
            <dd>{usage ? formatBytes(usage.memoryUsed) : "…"}</dd>
          </div>
        </dl>
      ) : null}
      {isAdmin ? <ContainerActions container={container} running={running} port={port} /> : null}
    </div>
  );
}

function ContainerActions({ container, running, port }: { container: DockerContainer; running: boolean; port?: number }) {
  const control = useControlContainer(container.id);
  const [error, setError] = useState<string>();
  const [asking, setAsking] = useState<ContainerAction>();
  const [busy, setBusy] = useState<ContainerAction>();
  const [showLogs, setShowLogs] = useState(false);
  const password = useWithPassword(setError);
  const name = container.service ?? container.name;

  const run = async (action: ContainerAction) => {
    setAsking(undefined);
    setError(undefined);
    setBusy(action);
    await password.run(() => control.mutateAsync(action));
    setBusy(undefined);
  };

  const actions: ContainerAction[] = running ? ["restart", "stop"] : ["start", "remove"];
  return (
    <div className="flex shrink-0 flex-col gap-2 lg:items-end">
      <div className="flex flex-wrap gap-1.5">
        <Button variant="ghost" size="sm" onClick={() => setShowLogs(true)}>
          <ScrollText aria-hidden className="h-3.5 w-3.5" />
          Logs
        </Button>
        {port ? (
          <Link to="/sites/new" search={{ port }} className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm hover:bg-muted" title="Put it behind a domain with HTTPS">
            <Globe aria-hidden className="h-3.5 w-3.5" />
            Site
          </Link>
        ) : null}
        {actions.map((action) => (
          <Button
            key={action}
            variant="outline"
            size="sm"
            disabled={busy !== undefined}
            isPending={busy === action}
            pendingLabel={`${LABEL[action]}…`}
            onClick={() => (action === "stop" || action === "remove" ? setAsking(action) : void run(action))}
          >
            {LABEL[action]}
          </Button>
        ))}
      </div>
      {error ? (
        <p role="alert" className="max-w-md text-xs text-danger">
          {error}
        </p>
      ) : null}
      {asking === "stop" ? (
        <ConfirmDialog destructive title={`Stop ${name}?`} confirmLabel="Stop" onCancel={() => setAsking(undefined)} onConfirm={() => void run("stop")}>
          It gets 10 seconds to finish, then is stopped. Anything that uses it stops answering until it is started again
          {container.project ? "" : ", and a restart policy may start it again after a reboot"}.
        </ConfirmDialog>
      ) : null}
      {asking === "remove" ? (
        <ConfirmDialog destructive title={`Remove ${name}?`} confirmLabel="Remove" onCancel={() => setAsking(undefined)} onConfirm={() => void run("remove")}>
          The container is deleted. Its image and volumes (your data) stay
          {container.project ? `, so running docker compose up in ${container.workingDir ?? "its folder"} brings it back` : ""}.
        </ConfirmDialog>
      ) : null}
      {showLogs ? <ContainerLogsDialog id={container.id} name={name} onClose={() => setShowLogs(false)} /> : null}
      <ReauthDialog
        open={password.asking}
        action={`remove ${name}`}
        onCancel={() => {
          password.cancel();
          setBusy(undefined);
        }}
        onConfirmed={() => void password.retry()}
      />
    </div>
  );
}
