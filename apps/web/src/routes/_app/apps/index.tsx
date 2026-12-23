import { createFileRoute } from "@tanstack/react-router";
import { AppsOverview } from "@/features/apps/components/apps-overview";
import { appsQueryOptions } from "@/features/apps/apps-hooks";

export const Route = createFileRoute("/_app/apps/")({
  loader: ({ context: { queryClient } }) => queryClient.prefetchQuery(appsQueryOptions()),
  head: () => ({ meta: [{ title: "Apps | Panel" }] }),
  component: AppsOverview,
});
