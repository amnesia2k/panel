import { Outlet, useNavigate } from "@tanstack/react-router";
import { SetupBanner } from "@/features/auth/components/setup-banner";
import { UserMenu } from "@/features/auth/components/user-menu";
import { useSystemInfo } from "@/features/monitoring/monitoring-hooks";
import { SITE } from "@/lib/site";
import { AppSidebar } from "./app-sidebar";
import { ThemeToggle } from "./theme-toggle";

/** Signed-in layout: sidebar, top bar, page content. */
export function AppShell() {
  const navigate = useNavigate();
  const systemInfo = useSystemInfo();
  return (
    <div className="flex min-h-screen">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2">
        Skip to content
      </a>
      <AppSidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center justify-between border-b border-border bg-surface px-4 md:px-6">
          <span className="font-display font-semibold md:hidden">{SITE.name}</span>
          {/* Which server this is, so a tab for one box isn't mistaken for another. */}
          {systemInfo.data ? (
            <span className="ml-3 truncate font-mono text-sm text-muted-foreground md:ml-0" title="Hostname">
              {systemInfo.data.hostname}
            </span>
          ) : null}
          <div className="ml-auto flex items-center gap-2">
            <ThemeToggle />
            <UserMenu onLoggedOut={() => void navigate({ to: "/login", replace: true })} />
          </div>
        </header>
        <SetupBanner />
        <main id="main" className="flex-1 p-4 md:p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
