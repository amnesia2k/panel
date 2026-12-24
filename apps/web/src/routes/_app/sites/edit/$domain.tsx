import { createFileRoute } from "@tanstack/react-router";
import { EditSitePage } from "@/features/sites/components/site-pages";
import { recipeQueryOptions } from "@/features/setup/setup-hooks";
import { SITE_RECIPE } from "@/features/sites/site-form";
import { sitesQueryOptions } from "@/features/sites/sites-hooks";
import { inBackground } from "@/lib/prefetch";

export const Route = createFileRoute("/_app/sites/edit/$domain")({
  loader: ({ context: { queryClient } }) =>
    inBackground(queryClient.prefetchQuery(sitesQueryOptions()), queryClient.prefetchQuery(recipeQueryOptions(SITE_RECIPE))),
  head: () => ({ meta: [{ title: "Edit site | Panel" }] }),
  component: EditSiteRoute,
});

function EditSiteRoute() {
  const { domain } = Route.useParams();
  return <EditSitePage domain={domain} />;
}
