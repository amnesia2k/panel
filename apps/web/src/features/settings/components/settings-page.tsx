import { PageHeader } from "@/components/layout/page-header";
import { useSession } from "@/features/auth/auth-hooks";
import { AccountPanel } from "./account-panel";
import { AllowlistPanel } from "./allowlist-panel";
import { AuditPanel } from "./audit-panel";
import { OtherAccountsPanel } from "./other-accounts-panel";
import { PanelAddressPanel } from "./panel-address-panel";
import { SessionsPanel } from "./sessions-panel";
import { TerminalPanel } from "./terminal-panel";
import { UpdatesPanel } from "./updates-panel";

/** Settings: your account, terminal and sessions; for admins also access, the panel's address, other accounts and the audit log; then updates. */
export function SettingsPage() {
  const session = useSession();
  const isAdmin = session.data?.role === "admin";
  // Root's setup session can only create the admin account.
  const setupOnly = session.data?.setupOnly === true;
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <PageHeader title="Settings" description="Your account and terminal, who can reach the panel, the audit log, and updates." />
      {setupOnly ? null : (
        <>
          <AccountPanel />
          <TerminalPanel />
          <SessionsPanel />
          {isAdmin ? (
            <>
              <OtherAccountsPanel />
              <AllowlistPanel />
              <PanelAddressPanel />
              <AuditPanel />
            </>
          ) : null}
        </>
      )}
      <UpdatesPanel />
    </div>
  );
}
