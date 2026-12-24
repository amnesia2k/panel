import { createFileRoute } from "@tanstack/react-router";
import { SitesOverview } from "@/features/sites/components/sites-overview";
import { sitesQueryOptions } from "@/features/sites/sites-hooks";
import { inBackground } from "@/lib/prefetch";

export const Route = createFileRoute("/_app/sites/")({
  loader: ({ context: { queryClient } }) => inBackground(queryClient.prefetchQuery(sitesQueryOptions())),
  head: () => ({ meta: [{ title: "Sites | Panel" }] }),
  component: SitesOverview,
});
