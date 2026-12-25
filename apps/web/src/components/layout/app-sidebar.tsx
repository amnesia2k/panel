import { Link } from "@tanstack/react-router";
import { NAV_SECTIONS } from "@/data/nav";
import { useHealth } from "@/features/health/health-hooks";
import { useSystemInfo } from "@/features/monitoring/monitoring-hooks";
import { useUpdateOverview } from "@/features/settings/updates-hooks";
import { formatPanelVersion } from "@/lib/panel-version";
import { SITE } from "@/lib/site";

interface SidebarNavProps {
  /** Called when a link is followed, so the phone drawer can close. */
  onNavigate?: () => void;
}

/** The brand, the grouped links and which server this is. Shared by the desktop sidebar and the phone drawer. */
export function SidebarNav({ onNavigate }: SidebarNavProps) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-14 shrink-0 items-center gap-2.5 px-5">
        <img src="favicon.svg" alt="" className="h-7 w-7" />
        <span className="font-display text-lg font-semibold">{SITE.name}</span>
      </div>
      <nav aria-label="Main" className="flex flex-1 flex-col gap-5 overflow-y-auto px-3 py-3">
        {NAV_SECTIONS.map((section) => (
          <div key={section.label} className="flex flex-col gap-0.5">
            <p className="px-3 pb-1 text-[11px] font-medium tracking-wider text-muted-foreground/80 uppercase">{section.label}</p>
            {section.items.map((item) =>
              item.to ? (
                <Link
                  key={item.label}
                  to={item.to}
                  onClick={onNavigate}
                  className="group relative flex items-center gap-3 rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                  activeProps={{ className: "bg-muted font-medium !text-foreground", "aria-current": "page" }}
                  // The dashboard is "/", which every path starts with.
                  activeOptions={{ exact: item.to === "/" }}
                >
                  {/* The active page's marker: a lit signal bar, like a status LED. */}
                  <span
                    aria-hidden
                    className="absolute top-2 bottom-2 left-0 w-0.5 rounded-full bg-signal opacity-0 group-aria-[current=page]:opacity-100"
                  />
                  <item.icon className="h-4 w-4 group-aria-[current=page]:text-signal-strong" aria-hidden />
                  {item.label}
                </Link>
              ) : (
                <span
                  key={item.label}
                  aria-disabled="true"
                  title={`Arrives in phase ${item.phase}`}
                  className="flex cursor-not-allowed items-center gap-3 rounded-md px-3 py-2 text-sm text-muted-foreground/55"
                >
                  <item.icon className="h-4 w-4" aria-hidden />
                  {item.label}
                  <span className="ml-auto rounded border border-border px-1.5 py-px font-mono text-[10px] tracking-wide uppercase">soon</span>
                </span>
              ),
            )}
          </div>
        ))}
      </nav>
      <ServerFooter onNavigate={onNavigate} />
    </div>
  );
}

/** Which box this is and which panel version runs it, so two tabs aren't mixed up. */
function ServerFooter({ onNavigate }: SidebarNavProps) {
  const system = useSystemInfo();
  const health = useHealth();
  const ok = health.data?.status === "ok";
  return (
    <div className="flex shrink-0 items-center gap-2.5 border-t border-border px-5 py-3 text-xs">
      <span
        aria-hidden
        className={ok ? "h-2 w-2 shrink-0 rounded-full bg-signal shadow-[0_0_6px_var(--signal)]" : "h-2 w-2 shrink-0 rounded-full bg-amber"}
      />
      <div className="min-w-0">
        <p className="truncate font-mono text-foreground" title="Hostname">
          {system.data?.hostname ?? "…"}
        </p>
        <p className="text-muted-foreground">
          <PanelVersion version={health.data?.version} onNavigate={onNavigate} />
          <span className="sr-only">{ok ? ", running normally" : health.data ? ", helper not answering" : ""}</span>
        </p>
      </div>
    </div>
  );
}

/** The sidebar on wide screens: sticky at full height, so only the page scrolls. */
export function AppSidebar() {
  return (
    <aside className="sticky top-0 hidden h-screen w-60 shrink-0 border-r border-border bg-surface md:block">
      <SidebarNav />
    </aside>
  );
}

/**
 * The running version, linking to Settings > Updates, with "update
 * available" beside it when a newer release is out.
 */
function PanelVersion({ version, onNavigate }: { version: string | undefined; onNavigate?: () => void }) {
  const overview = useUpdateOverview();
  if (!version) return <>Panel</>;
  return (
    <Link to="/settings" search={{ tab: "updates" }} onClick={onNavigate} className="hover:text-foreground" title="Settings > Updates">
      Panel <span className="font-mono">{formatPanelVersion(version)}</span>
      {overview.data?.available ? <span className="ml-1.5 text-signal-strong">update available</span> : null}
    </Link>
  );
}
