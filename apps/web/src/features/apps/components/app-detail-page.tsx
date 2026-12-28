import { InlineError } from "@/components/ui/inline-error";
import { PageHeader } from "@/components/layout/page-header";
import { OpenTerminalHere } from "@/features/terminal/components/open-terminal-here";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, FolderOpen, Globe, Rocket } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { useSession } from "@/features/auth/auth-hooks";
import { formatMemory, shortCommit } from "../app-form";
import { linkButton, primaryLink } from "@/components/ui/link-styles";
import type { AppAction, AppEntry } from "../apps-contracts";
import { useApps, useControlApp } from "../apps-hooks";
import { AppStateBadge, ExposedPortsWarning } from "./app-badges";
import { AppDeploys } from "./app-deploys";
import { AppEnvEditor } from "./app-env-editor";
import { AppPageGuide } from "./app-guides";
import { AppLogs } from "./app-logs";
import { AppWebhook } from "./app-webhook";

/** One app: how it runs, its controls, logs, .env, webhook and deploys. */
export function AppDetailPage({ name }: { name: string }) {
  const session = useSession();
  const isAdmin = session.data?.role === "admin";
  return (
    <FindApp name={name}>
      {(app) => (
        <div className="mx-auto flex max-w-7xl flex-col gap-6">
          <PageHeader
            eyebrow={<BackToApps />}
            title={
              <span className="flex flex-wrap items-center gap-3">
                {app.settings.name}
                <AppStateBadge status={app.status} />
              </span>
            }
            description={
              <span className="font-mono break-all">
                {app.settings.repo} · {app.settings.branch} · {shortCommit(app.commit)}
              </span>
            }
            help={<AppPageGuide app={app.settings} />}
            actions={
              isAdmin ? (
                <>
                <Link to="/apps/$name/deploy" params={{ name }} className={primaryLink}>
                  <Rocket aria-hidden className="h-4 w-4" />
                  Deploy
                </Link>
                <Link to="/sites/new" search={{ port: app.settings.port }} className={linkButton}>
                  <Globe aria-hidden className="h-4 w-4" />
                  Create a site for it
                </Link>
                {/* Deployed apps live in /var/www/<name> (AppSettings.Dir in the helper). */}
                <Link to="/files" search={{ dir: `/var/www/${name}`, path: "" }} className={linkButton}>
                  <FolderOpen aria-hidden className="h-4 w-4" />
                  Browse files
                </Link>
                <OpenTerminalHere dir={`/var/www/${name}`} />
                </>
              ) : null
            }
          />
          <ExposedPortsWarning exposed={app.status.exposed} />
          <StatusPanel app={app} isAdmin={isAdmin} />
          {isAdmin ? (
            <>
              <AppLogs name={name} />
              <AppEnvEditor name={name} runtime={app.settings.runtime} />
              <AppWebhook name={name} enabled={app.webhook} branch={app.settings.branch} />
              <AppDeploys name={name} />
              <Panel>
                <PanelHeader title="Delete" />
                <PanelBody className="flex flex-wrap items-center justify-between gap-3 text-sm">
                  <p className="text-muted-foreground">Stops the app and removes it from the panel. You choose whether its files go too.</p>
                  <Link to="/apps/$name/delete" params={{ name }} className={linkButton}>
                    Delete this app
                  </Link>
                </PanelBody>
              </Panel>
            </>
          ) : null}
        </div>
      )}
    </FindApp>
  );
}

const ACTIONS: readonly { action: AppAction; label: string; pending: string }[] = [
  { action: "restart", label: "Restart", pending: "Restarting…" },
  { action: "stop", label: "Stop", pending: "Stopping…" },
  { action: "start", label: "Start", pending: "Starting…" },
];

function StatusPanel({ app, isAdmin }: { app: AppEntry; isAdmin: boolean }) {
  const control = useControlApp(app.settings.name);
  const s = app.settings;
  return (
    <Panel>
      <PanelHeader title="Status" />
      <PanelBody className="flex flex-col gap-4 text-sm">
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1">
          <dt className="text-muted-foreground">Runs with</dt>
          <dd>{s.runtime === "pm2" ? `PM2${s.nodeVersion && s.nodeVersion !== "default" ? `, Node.js ${s.nodeVersion}` : ""}` : "Docker Compose"}</dd>
          <dt className="text-muted-foreground">Runs as</dt>
          <dd className="font-mono">{s.user}</dd>
          <dt className="text-muted-foreground">Folder</dt>
          <dd className="font-mono">/var/www/{s.name}</dd>
          <dt className="text-muted-foreground">Port</dt>
          <dd className="font-mono">{s.port}</dd>
        </dl>
        {app.status.error ? <p className="rounded-md bg-amber-soft px-3 py-2">{app.status.error}</p> : null}
        {app.status.processes.length > 0 ? (
          <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
            {app.status.processes.map((p) => (
              <li key={p.name} className="flex flex-wrap gap-x-4 px-3 py-2">
                <span className="font-mono">{p.name}</span>
                <span>{p.status}</span>
                {p.cpu !== undefined ? <span className="text-muted-foreground">CPU {p.cpu}%</span> : null}
                {p.memory !== undefined ? <span className="text-muted-foreground">{formatMemory(p.memory)}</span> : null}
                {p.restarts !== undefined ? <span className="text-muted-foreground">{p.restarts} restarts</span> : null}
              </li>
            ))}
          </ul>
        ) : null}
        {isAdmin ? (
          <div className="flex flex-wrap gap-2">
            {ACTIONS.map((a) => (
              <Button
                key={a.action}
                variant="outline"
                size="sm"
                disabled={control.isPending}
                isPending={control.isPending && control.variables === a.action}
                pendingLabel={a.pending}
                onClick={() => control.mutate(a.action)}
              >
                {a.label}
              </Button>
            ))}
          </div>
        ) : null}
        {control.isError ? (
          <InlineError>
            {control.error.message}
          </InlineError>
        ) : null}
      </PanelBody>
    </Panel>
  );
}

function BackToApps() {
  return (
    <Link to="/apps" className="flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
      <ArrowLeft aria-hidden className="h-4 w-4" />
      Apps
    </Link>
  );
}

/** Finds the panel's app by name, or explains why there isn't one. */
export function FindApp({ name, children }: { name: string; children: (app: AppEntry) => ReactNode }) {
  const apps = useApps();
  if (apps.isPending) return <LoadingState />;
  if (apps.isError) return <ErrorState message={apps.error.message} />;
  const app = apps.data.find((a) => a.settings.name === name);
  if (!app) {
    return (
      <div className="mx-auto flex max-w-7xl flex-col gap-6">
        <BackToApps />
        <ErrorState message={`The panel has no app called ${name}. It may have been deleted.`} />
      </div>
    );
  }
  return children(app);
}
