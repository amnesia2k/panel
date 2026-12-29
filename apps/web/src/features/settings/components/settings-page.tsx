import { Link } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/page-header";
import { useSession } from "@/features/auth/auth-hooks";
import { cn } from "@/lib/cn";
import { SETTINGS_TAB_LABEL, activeSettingsTab, visibleSettingsTabs, type SettingsTab } from "../settings-tabs";
import { ServerUpdatesPanel } from "@/features/server-updates/components/server-updates-panel";
import { BrowserTerminalPanel } from "@/features/terminal/components/browser-terminal-panel";
import { AccountPanel } from "./account-panel";
import { AllowlistPanel } from "./allowlist-panel";
import { AuditPanel } from "./audit-panel";
import { OtherAccountsPanel } from "./other-accounts-panel";
import { PanelAddressPanel } from "./panel-address-panel";
import { RootLoginPanel } from "./root-login-panel";
import { SessionsPanel } from "./sessions-panel";
import { TerminalPanel } from "./terminal-panel";
import { UpdatesPanel } from "./updates-panel";

/**
 * Settings, one tab per area: the page had grown long enough that Updates sat
 * several screens down. Each tab is a ?tab= value so links (the update badge,
 * a job's back link) open the right one.
 */
export function SettingsPage({ tab }: { tab: SettingsTab }) {
  const session = useSession();
  const isAdmin = session.data?.role === "admin";
  // Root's setup session can only create the admin account.
  const setupOnly = session.data?.setupOnly === true;
  const tabs = visibleSettingsTabs(isAdmin, setupOnly);
  const active = activeSettingsTab(tab, tabs);
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6">
      <PageHeader title="Settings" description="Your account and terminal, who can reach the panel, the audit log, and updates for the server and the panel." />
      {/* Scrolls sideways on a phone instead of wrapping into a second row. */}
      <nav aria-label="Settings sections" className="-mx-1 flex gap-1 overflow-x-auto border-b border-border px-1">
        {tabs.map((t) => (
          <Link
            key={t}
            to="/settings"
            search={{ tab: t }}
            aria-current={t === active ? "page" : undefined}
            className={cn(
              "-mb-px shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-sm",
              t === active ? "border-signal-strong font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {SETTINGS_TAB_LABEL[t]}
          </Link>
        ))}
      </nav>
      {active === "account" ? (
        <>
          <AccountPanel />
          <SessionsPanel />
        </>
      ) : null}
      {active === "terminal" ? <TerminalPanel /> : null}
      {active === "accounts" ? <OtherAccountsPanel /> : null}
      {active === "access" ? (
        <>
          <AllowlistPanel />
          <RootLoginPanel />
          <BrowserTerminalPanel />
          <PanelAddressPanel />
        </>
      ) : null}
      {active === "audit" ? <AuditPanel /> : null}
      {active === "server-updates" ? <ServerUpdatesPanel /> : null}
      {active === "updates" ? <UpdatesPanel /> : null}
    </div>
  );
}
