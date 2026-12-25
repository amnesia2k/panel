import { PageHeader } from "@/components/layout/page-header";
import { TerminalPanel } from "./terminal-panel";
import { UpdatesPanel } from "./updates-panel";

/** Settings: the panel's own updates, then your account and terminal. */
export function SettingsPage() {
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <PageHeader title="Settings" description="The panel's version and updates, and your account and terminal on this server." />
      <UpdatesPanel />
      <TerminalPanel />
    </div>
  );
}
