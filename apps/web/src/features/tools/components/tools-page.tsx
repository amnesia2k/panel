import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { linkButton } from "@/components/ui/link-styles";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { StatusBadge } from "@/components/ui/status-badge";
import type { Tool } from "../tools-contracts";
import { countInstalled, shortVersion, sourceLabel, toolStateLabel, toolTone } from "../tools-format";
import { useTools } from "../tools-hooks";
import { ToolsGuide } from "./tools-guide";

/** Every command-line tool Panel knows, one card each, detected live. */
export function ToolsPage() {
  const tools = useTools();
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6">
      <PageHeader
        title="Tools"
        description={
          tools.data
            ? `The command-line tools most setups expect. ${countInstalled(tools.data)} of ${tools.data.length} are installed.`
            : "The command-line tools most setups expect, and which of them this server has."
        }
        help={<ToolsGuide />}
        actions={
          <Link to="/setup/recipes/$recipeId" params={{ recipeId: "essentials" }} className={linkButton}>
            Install the basics together
          </Link>
        }
      />
      {tools.isPending ? <LoadingState label="Checking which tools are installed…" /> : null}
      {tools.isError ? <ErrorState message={tools.error.message} /> : null}
      {tools.data ? (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {tools.data.map((tool) => (
            <li key={tool.id}>
              <ToolCard tool={tool} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function ToolCard({ tool }: { tool: Tool }) {
  return (
    <Link
      to="/tools/$toolId"
      params={{ toolId: tool.id }}
      className="group flex h-full flex-col gap-3 rounded-lg border border-border bg-surface p-4 transition-colors hover:bg-muted"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium">{tool.name}</p>
          <p className="font-mono text-xs text-muted-foreground">{tool.command}</p>
        </div>
        <StatusBadge tone={toolTone(tool)} className="shrink-0">
          {toolStateLabel(tool)}
        </StatusBadge>
      </div>
      <p className="flex-1 text-sm text-muted-foreground">{tool.purpose}</p>
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="truncate">
          {tool.installed ? sourceLabel(tool) : "Not installed"}
          {tool.version ? <span className="font-mono"> · {shortVersion(tool.version)}</span> : null}
        </span>
        <ChevronRight aria-hidden className="h-4 w-4 shrink-0 transition-transform group-hover:translate-x-0.5" />
      </div>
    </Link>
  );
}
