import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { SettingsPage } from "@/features/settings/components/settings-page";
import { sessionsQueryOptions, totpStatusQueryOptions } from "@/features/settings/security-hooks";
import { SETTINGS_TABS } from "@/features/settings/settings-tabs";
import { updateOverviewQueryOptions } from "@/features/settings/updates-hooks";
import { inBackground } from "@/lib/prefetch";

/** ?tab=account|terminal|accounts|access|audit|server-updates|updates (Your account when absent). */
const searchSchema = z.object({
  tab: z.enum(SETTINGS_TABS).catch("account"),
});

export const Route = createFileRoute("/_app/settings")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ tab: search.tab }),
  loader: ({ context: { queryClient }, deps }) => {
    // The update check feeds the top bar's badge too, so it starts on every tab.
    inBackground(queryClient.prefetchQuery(updateOverviewQueryOptions()));
    if (deps.tab === "account") {
      inBackground(queryClient.prefetchQuery(totpStatusQueryOptions()));
      inBackground(queryClient.prefetchQuery(sessionsQueryOptions(false)));
    }
  },
  head: () => ({ meta: [{ title: "Settings | Panel" }] }),
  component: SettingsRoute,
});

function SettingsRoute() {
  const { tab } = Route.useSearch();
  return <SettingsPage tab={tab} />;
}
