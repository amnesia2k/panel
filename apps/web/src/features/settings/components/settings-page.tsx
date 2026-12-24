import { PageHeader } from "@/components/layout/page-header";
import { UpdatesPanel } from "./updates-panel";

/** Settings: the panel's own settings. Updates first; the rest arrives in Phase 6. */
export function SettingsPage() {
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <PageHeader title="Settings" description="The panel itself: its version and updates." />
      <UpdatesPanel />
    </div>
  );
}
