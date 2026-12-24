import { Link } from "@tanstack/react-router";
import { GitBranch, Plus } from "lucide-react";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { useSession } from "@/features/auth/auth-hooks";
import { shortCommit } from "../app-form";
import { primaryLink } from "@/components/ui/link-styles";
import type { AppEntry } from "../apps-contracts";
import { useApps } from "../apps-hooks";
import { AppStateBadge, ExposedPortsWarning } from "./app-badges";
import { AppsPageGuide } from "./app-guides";
import { OtherApps } from "./other-apps";
import { PageHeader } from "@/components/layout/page-header";

/** Apps: the panel's deployed apps, each run by one of the server's accounts. */
export function AppsOverview() {
  const session = useSession();
  const apps = useApps();
  const isAdmin = session.data?.role === "admin";
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <PageHeader
        title="Apps"
        description="Deploy an app from GitHub, GitLab or any Git server, keep it running with PM2 or Docker Compose, and roll back if a new version doesn't start."
        help={<AppsPageGuide />}
        actions={
          isAdmin ? (
            <Link to="/apps/new" className={primaryLink}>
              <Plus aria-hidden className="h-4 w-4" />
              Add an app
            </Link>
          ) : null
        }
      />
      {apps.isPending ? <LoadingState /> : null}
      {apps.isError ? <ErrorState message={apps.error.message} /> : null}
      {apps.data ? (
        <Panel>
          <PanelHeader title="Your apps" />
          <PanelBody>
            {apps.data.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No apps deployed by the panel yet. Add one to deploy it from its Git repository; apps already on this server are
                listed below.
              </p>
            ) : (
              <ul className="flex flex-col divide-y divide-border">
                {apps.data.map((app) => (
                  <AppRow key={app.settings.name} app={app} />
                ))}
              </ul>
            )}
          </PanelBody>
        </Panel>
      ) : null}
      <OtherApps />
    </div>
  );
}

function AppRow({ app }: { app: AppEntry }) {
  const s = app.settings;
  return (
    <li className="flex flex-col gap-2 py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-2">
        <Link to="/apps/$name" params={{ name: s.name }} className="font-medium hover:underline">
          {s.name}
        </Link>
        <AppStateBadge status={app.status} />
      </div>
      <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
        <GitBranch aria-hidden className="h-3.5 w-3.5" />
        <span className="font-mono">{s.branch}</span>
        <span className="font-mono">{shortCommit(app.commit)}</span>·<span>{s.runtime === "pm2" ? "PM2" : "Docker Compose"}</span>·
        <span>port {s.port}</span>·<span>runs as <span className="font-mono">{s.user}</span></span>
      </p>
      <ExposedPortsWarning exposed={app.status.exposed} />
    </li>
  );
}
