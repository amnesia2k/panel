import { Outlet, useNavigate } from "@tanstack/react-router";
import { Menu } from "lucide-react";
import { useState } from "react";
import { SetupBanner } from "@/features/auth/components/setup-banner";
import { UserMenu } from "@/features/auth/components/user-menu";
import { StalePageBar } from "@/features/health/components/stale-page-bar";
import { useSystemInfo } from "@/features/monitoring/monitoring-hooks";
import { ServerUpdatesBadge } from "@/features/server-updates/components/server-updates-badge";
import { UpdateBadge } from "@/features/settings/components/update-badge";
import { SITE } from "@/lib/site";
import { AppSidebar } from "./app-sidebar";
import { MobileNav } from "./mobile-nav";
import { NavigationGuard } from "./navigation-guard";
import { ThemeToggle } from "./theme-toggle";

/** Signed-in layout: sidebar (a drawer on phones), top bar, page content. */
export function AppShell() {
  const navigate = useNavigate();
  const systemInfo = useSystemInfo();
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <div className="flex min-h-screen">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2">
        Skip to content
      </a>
      <AppSidebar />
      <MobileNav open={menuOpen} onClose={() => setMenuOpen(false)} />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-border bg-background/85 px-3 backdrop-blur md:px-6">
          <button
            type="button"
            onClick={() => setMenuOpen(true)}
            aria-label="Open menu"
            aria-haspopup="dialog"
            className="rounded-md p-2 text-muted-foreground hover:bg-muted hover:text-foreground md:hidden"
          >
            <Menu aria-hidden className="h-5 w-5" />
          </button>
          <span className="font-display font-semibold md:hidden">{SITE.name}</span>
          {/* Which server this is, so a tab for one box isn't mistaken for another. */}
          {systemInfo.data ? (
            <span className="ml-1 hidden truncate font-mono text-sm text-muted-foreground sm:inline md:ml-0" title="Hostname">
              {systemInfo.data.hostname}
            </span>
          ) : null}
          <div className="ml-auto flex items-center gap-1.5">
            <ServerUpdatesBadge />
            <UpdateBadge />
            <ThemeToggle />
            <UserMenu onLoggedOut={() => void navigate({ to: "/login", replace: true })} />
          </div>
        </header>
        <StalePageBar />
        <SetupBanner />
        <main id="main" className="flex-1 px-4 py-6 md:px-8 md:py-8">
          <Outlet />
        </main>
        <NavigationGuard />
      </div>
    </div>
  );
}
