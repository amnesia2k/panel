import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { linkButton, primaryLink } from "@/components/ui/link-styles";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { StatusBadge } from "@/components/ui/status-badge";
import { useSession } from "@/features/auth/auth-hooks";
import type { Tool } from "../tools-contracts";
import { canInstall, canInstallRelease, canRemove, hasUpdate, shortVersion, sourceLabel, toolStateLabel, toolTone } from "../tools-format";
import { useTools } from "../tools-hooks";
import { ToolGuide } from "./tools-guide";

/** One tool: what it is for, what is installed, and install or remove it on its own. */
export function ToolDetailPage({ toolId }: { toolId: string }) {
  const tools = useTools();
  const tool = tools.data?.find((t) => t.id === toolId);
  const back = (
    <Link to="/tools" className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground">
      <ArrowLeft aria-hidden className="h-4 w-4" />
      Tools
    </Link>
  );

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6">
      <PageHeader
        eyebrow={back}
        title={
          <span className="flex flex-wrap items-center gap-3">
            {tool?.name ?? toolId}
            {tool ? <StatusBadge tone={toolTone(tool)}>{toolStateLabel(tool)}</StatusBadge> : null}
          </span>
        }
        description={tool?.purpose}
        help={tool ? <ToolGuide tool={tool} /> : undefined}
      />
      {tools.isPending ? <LoadingState /> : null}
      {tools.isError ? <ErrorState message={tools.error.message} /> : null}
      {tools.data && !tool ? <ErrorState message={`Panel doesn't know a tool named ${toolId}.`} /> : null}
      {tool ? <ToolBody tool={tool} /> : null}
    </div>
  );
}

function ToolBody({ tool }: { tool: Tool }) {
  const session = useSession();
  const isAdmin = session.data?.role === "admin";
  return (
    <Panel>
      <PanelHeader title="On this server" />
      <PanelBody className="flex flex-col gap-5">
        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
          <Fact label="Package">
            <span className="font-mono">{tool.package}</span>
          </Fact>
          <Fact label="Where it came from">{sourceLabel(tool)}</Fact>
          <Fact label="Installed version">{tool.version ? <span className="font-mono">{shortVersion(tool.version)}</span> : "—"}</Fact>
          <Fact label="Your distribution offers">
            {tool.candidate ? <span className="font-mono">{shortVersion(tool.candidate)}</span> : "Not in the package lists"}
          </Fact>
          <Fact label="Command">
            <span className="font-mono">{tool.path || tool.command}</span>
          </Fact>
        </dl>
        <Advice tool={tool} />
        {isAdmin ? (
          <div className="flex flex-wrap gap-2">
            {canInstall(tool) ? (
              <Link to="/tools/install/$toolId" params={{ toolId: tool.id }} className={primaryLink}>
                Install {tool.name}
              </Link>
            ) : null}
            {canInstallRelease(tool) ? (
              <Link to="/tools/release/$toolId" params={{ toolId: tool.id }} className={tool.installed ? primaryLink : linkButton}>
                Install the official release
              </Link>
            ) : null}
            {tool.settings && tool.installed ? (
              <Link to="/tools/settings/$toolId" params={{ toolId: tool.id }} className={linkButton}>
                Settings for your account
              </Link>
            ) : null}
            {tool.config && tool.installed ? (
              <Link to="/tools/config/$toolId" params={{ toolId: tool.id }} className={linkButton}>
                Open config file
              </Link>
            ) : null}
            {canRemove(tool) ? (
              <Link to="/tools/remove/$toolId" params={{ toolId: tool.id }} className={linkButton}>
                Remove {tool.name}
              </Link>
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">Only admins can install and remove tools.</p>
        )}
      </PanelBody>
    </Panel>
  );
}

function Advice({ tool }: { tool: Tool }) {
  if (tool.source === "release") {
    return (
      <p className="rounded-md bg-muted px-3 py-2 text-sm">
        This is the official release Panel installed in /opt. To go back to your distribution&apos;s version, undo its job in
        Server setup&apos;s job history.
      </p>
    );
  }
  if (canInstallRelease(tool) && tool.installed) {
    return (
      <p className="rounded-md bg-signal-soft px-3 py-2 text-sm">
        Your distribution&apos;s {tool.name} is older than most starter configs need. Install the official release: it is used
        instead, and the distribution&apos;s copy stays installed.
      </p>
    );
  }
  if (tool.source === "manual" || tool.source === "snap") {
    return (
      <p className="rounded-md bg-muted px-3 py-2 text-sm">
        {tool.name} was put here without apt, so Panel leaves it alone: remove or update it the way it was installed.
      </p>
    );
  }
  if (hasUpdate(tool)) {
    return (
      <p className="rounded-md bg-signal-soft px-3 py-2 text-sm">
        A newer version is available. <Link to="/setup/recipes/$recipeId" params={{ recipeId: "system-upgrade" }} className="underline">Update the system</Link> to install it with everything else.
      </p>
    );
  }
  if (!tool.installed && !tool.candidate) {
    return (
      <p className="rounded-md bg-muted px-3 py-2 text-sm">
        The package lists don&apos;t have {tool.package} yet. Installing refreshes them first, so this usually still works.
      </p>
    );
  }
  return null;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
