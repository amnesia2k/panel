import { Link } from "@tanstack/react-router";
import { Folder, FolderOpen, GitBranch } from "lucide-react";
import { linkButton } from "@/components/ui/link-styles";
import { useSession } from "@/features/auth/auth-hooks";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { StatusBadge } from "@/components/ui/status-badge";
import type { OtherApp } from "../apps-contracts";
import { useOtherApps } from "../apps-hooks";

const RUN_KINDS: Record<OtherApp["runs"][number]["kind"], string> = {
  pm2: "PM2",
  compose: "Docker Compose",
  service: "systemd service",
  process: "program",
};

/**
 * Apps the panel didn't deploy, and every folder in /var/www and /srv,
 * read-only: so someone whose server already runs apps sees them all, with
 * who owns each folder and how it runs.
 */
export function OtherApps() {
  const others = useOtherApps();
  const isAdmin = useSession().data?.role === "admin";
  if (others.isPending) return <LoadingState />;
  if (others.isError) return <ErrorState message={others.error.message} />;
  if (others.data.length === 0) return null;
  return (
    <Panel>
      <PanelHeader title="Other apps and folders on this server" />
      <PanelBody>
        <p className="mb-3 text-sm text-muted-foreground">
          Set up outside the panel, plus every folder in /var/www and /srv. Shown read-only: the panel doesn't change them.
        </p>
        <ul className="flex flex-col divide-y divide-border">
          {others.data.map((app) => (
            <OtherAppRow key={app.dir} app={app} isAdmin={isAdmin} />
          ))}
        </ul>
      </PanelBody>
    </Panel>
  );
}

function OtherAppRow({ app, isAdmin }: { app: OtherApp; isAdmin: boolean }) {
  return (
    <li className="flex flex-col gap-1.5 py-3 text-sm first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-2">
        <Folder aria-hidden className="h-4 w-4 text-muted-foreground" />
        <code className="font-medium">{app.dir}</code>
        {app.owner ? (
          <span className="text-muted-foreground">
            owned by <span className="font-mono">{app.owner}</span>
          </span>
        ) : null}
        {app.runs.length === 0 ? <StatusBadge tone="neutral">Not running</StatusBadge> : null}
        {isAdmin ? (
          <Link to="/files" search={{ dir: app.dir, path: "" }} className={`${linkButton} ml-auto`}>
            <FolderOpen aria-hidden className="h-4 w-4" />
            Browse files
          </Link>
        ) : null}
      </div>
      {app.runs.map((run) => (
        <p key={`${run.kind}:${run.name}`} className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
          <StatusBadge tone={isUp(run.status) ? "healthy" : "attention"}>{run.status}</StatusBadge>
          <span>
            {RUN_KINDS[run.kind]} <span className="font-mono">{run.name}</span>
          </span>
          {run.kind === "compose" ? null : (
            <span>
              as <span className="font-mono">{run.user}</span>
            </span>
          )}
        </p>
      ))}
      {app.repo || app.branch ? (
        <p className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
          <GitBranch aria-hidden className="h-3.5 w-3.5" />
          {app.branch ? <span className="font-mono">{app.branch}</span> : null}
          {app.repo ? <span className="break-all font-mono text-xs">{app.repo}</span> : null}
        </p>
      ) : null}
      {app.ports.length > 0 ? (
        <p className="text-muted-foreground">
          {app.ports.length === 1 ? "Port" : "Ports"} {app.ports.join(", ")}
        </p>
      ) : null}
    </li>
  );
}

function isUp(status: string): boolean {
  return status === "online" || status === "running";
}
