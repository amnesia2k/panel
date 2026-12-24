import { createFileRoute } from "@tanstack/react-router";
import { SettingsPage } from "@/features/settings/components/settings-page";
import { updateOverviewQueryOptions } from "@/features/settings/updates-hooks";
import { inBackground } from "@/lib/prefetch";

export const Route = createFileRoute("/_app/settings")({
  loader: ({ context: { queryClient } }) => inBackground(queryClient.prefetchQuery(updateOverviewQueryOptions())),
  head: () => ({ meta: [{ title: "Settings | Panel" }] }),
  component: SettingsPage,
});
