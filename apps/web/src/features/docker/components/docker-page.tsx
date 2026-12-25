import { Link } from "@tanstack/react-router";
import { Boxes, FolderOpen } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { Panel, PanelBody } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { useSession } from "@/features/auth/auth-hooks";
import type { DockerOverview } from "../docker-contracts";
import { groupContainers } from "../docker-format";
import { useDocker } from "../docker-hooks";
import { ContainerRow } from "./container-row";
import { DockerGuide } from "./docker-guide";
import { DockerImages } from "./docker-images";
import { DockerResources } from "./docker-resources";
import { useContainerStats } from "./use-container-stats";

/** The Docker recipe in Server setup. */
const DOCKER_RECIPE = "docker";

/** Docker: containers by Compose project with live usage, then images, volumes and networks. */
export function DockerPage() {
  const docker = useDocker();
  const session = useSession();
  const isAdmin = session.data?.role === "admin";
  const usage = useContainerStats(docker.data?.available === true);
  const version = docker.data?.version;

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6">
      <PageHeader
        title="Docker"
        description={version ? `Containers, images and volumes. Docker ${version}.` : "Containers, images and volumes."}
        help={<DockerGuide />}
      />
      {docker.isPending ? <LoadingState label="Asking Docker…" /> : null}
      {docker.isError ? <ErrorState message={docker.error.message} /> : null}
      {docker.data && !docker.data.available ? <NotAvailable overview={docker.data} /> : null}
      {docker.data?.available ? (
        <>
          <Containers overview={docker.data} usage={usage} isAdmin={isAdmin} />
          <DockerImages images={docker.data.images} isAdmin={isAdmin} />
          <DockerResources volumes={docker.data.volumes} networks={docker.data.networks} />
        </>
      ) : null}
    </div>
  );
}

function Containers({ overview, usage, isAdmin }: { overview: DockerOverview; usage: ReturnType<typeof useContainerStats>; isAdmin: boolean }) {
  if (overview.containers.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-border px-5 py-8 text-center text-sm text-muted-foreground">
        No containers yet. Deploy a Docker app from Apps, or run docker compose up in a project folder.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {groupContainers(overview.containers).map((group) => (
        <Panel key={group.project ?? "(none)"} className="overflow-hidden">
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-3">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold">{group.project ?? "Started on their own"}</h2>
              {group.workingDir ? <p className="truncate font-mono text-xs text-muted-foreground">{group.workingDir}</p> : null}
            </div>
            {group.workingDir && isAdmin ? (
              <Link to="/files" search={{ dir: group.workingDir, path: "" }} className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
                <FolderOpen aria-hidden className="h-3.5 w-3.5" />
                Browse files
              </Link>
            ) : null}
          </header>
          <ul className="divide-y divide-border">
            {group.containers.map((container) => (
              <li key={container.id}>
                <ContainerRow container={container} usage={usage.get(container.id)} isAdmin={isAdmin} />
              </li>
            ))}
          </ul>
        </Panel>
      ))}
    </div>
  );
}

function NotAvailable({ overview }: { overview: DockerOverview }) {
  return (
    <Panel>
      <PanelBody className="flex flex-col items-start gap-3 pt-5 text-sm">
        <p className="flex items-center gap-2 font-medium">
          <Boxes aria-hidden className="h-4 w-4" />
          {overview.installed ? "Docker isn't running" : "Docker isn't installed"}
        </p>
        <p className="text-muted-foreground">{overview.message}</p>
        {overview.installed ? (
          <p className="text-muted-foreground">
            Start it over SSH with <code>sudo systemctl start docker</code>, then check <code>sudo journalctl -u docker</code> if it
            won&apos;t.
          </p>
        ) : (
          <Link
            to="/setup/recipes/$recipeId"
            params={{ recipeId: DOCKER_RECIPE }}
            className="inline-flex h-8 items-center rounded-md bg-signal-strong px-3 font-medium text-on-signal hover:opacity-90"
          >
            Set up Docker
          </Link>
        )}
      </PanelBody>
    </Panel>
  );
}
