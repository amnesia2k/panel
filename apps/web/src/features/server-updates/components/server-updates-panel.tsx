import { Link } from "@tanstack/react-router";
import { ShieldAlert } from "lucide-react";
import { primaryLink } from "@/components/ui/link-styles";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { useSession } from "@/features/auth/auth-hooks";
import { ServerUpdatesGuide } from "@/features/setup/guides/system-guides";
import { listsAge, orderedPackages, waitingSummary } from "../server-updates-format";
import { useServerUpdates } from "../server-updates-hooks";

/** Packages listed before the rest fold away. */
const SHOWN_PACKAGES = 12;

/**
 * Settings › Server updates: the package updates waiting on this server, and
 * the way to install them. Installing updates is recurring, not a one-time
 * setup step, so it lives here rather than in Server setup.
 */
export function ServerUpdatesPanel() {
  const isAdmin = useSession().data?.role === "admin";
  const updates = useServerUpdates();
  return (
    <Panel>
      <PanelHeader title="Server updates" />
      <PanelBody className="flex flex-col gap-4 text-sm">
        <ServerUpdatesGuide />
        {updates.isPending ? <LoadingState label="Asking apt what is waiting…" /> : null}
        {updates.isError ? <ErrorState message={updates.error.message} /> : null}
        {updates.data ? (
          <>
            <div>
              <p className="text-base font-medium">{waitingSummary(updates.data)}</p>
              <p className="text-muted-foreground">{listsAge(updates.data)}</p>
            </div>
            {updates.data.packages.length > 0 ? <PackageList packages={orderedPackages(updates.data)} /> : null}
            {isAdmin ? (
              <div className="flex flex-wrap items-center gap-3">
                <Link to="/setup/recipes/$recipeId" params={{ recipeId: "system-upgrade" }} className={primaryLink}>
                  Install updates
                </Link>
                <p className="text-xs text-muted-foreground">You see exactly what will change before anything runs.</p>
              </div>
            ) : (
              <p className="text-muted-foreground">An admin installs updates.</p>
            )}
          </>
        ) : null}
      </PanelBody>
    </Panel>
  );
}

function PackageList({ packages }: { packages: { name: string; security: boolean }[] }) {
  const shown = packages.slice(0, SHOWN_PACKAGES);
  const rest = packages.slice(SHOWN_PACKAGES);
  return (
    <div>
      <ul className="flex flex-wrap gap-1.5">
        {shown.map((p) => (
          <PackageChip key={p.name} {...p} />
        ))}
      </ul>
      {rest.length > 0 ? (
        <details className="mt-2">
          <summary className="cursor-pointer text-muted-foreground hover:text-foreground">{rest.length} more</summary>
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {rest.map((p) => (
              <PackageChip key={p.name} {...p} />
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function PackageChip({ name, security }: { name: string; security: boolean }) {
  return (
    <li
      className={
        security
          ? "inline-flex items-center gap-1 rounded border border-amber bg-amber-soft px-1.5 py-0.5 font-mono text-xs"
          : "rounded border border-border px-1.5 py-0.5 font-mono text-xs"
      }
      title={security ? "Has a security fix" : undefined}
    >
      {security ? <ShieldAlert aria-label="Security fix" className="h-3 w-3" /> : null}
      {name}
    </li>
  );
}
