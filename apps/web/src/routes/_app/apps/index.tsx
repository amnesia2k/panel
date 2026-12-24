import { createFileRoute } from "@tanstack/react-router";
import { AppsOverview } from "@/features/apps/components/apps-overview";
import { appsQueryOptions, otherAppsQueryOptions } from "@/features/apps/apps-hooks";
import { inBackground } from "@/lib/prefetch";

export const Route = createFileRoute("/_app/apps/")({
  loader: ({ context: { queryClient } }) =>
    inBackground(queryClient.prefetchQuery(appsQueryOptions()), queryClient.prefetchQuery(otherAppsQueryOptions())),
  head: () => ({ meta: [{ title: "Apps | Panel" }] }),
  component: AppsOverview,
});
