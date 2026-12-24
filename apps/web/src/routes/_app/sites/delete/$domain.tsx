import { createFileRoute } from "@tanstack/react-router";
import { DeleteSitePage } from "@/features/sites/components/site-pages";
import { recipeQueryOptions } from "@/features/setup/setup-hooks";
import { SITE_REMOVE_RECIPE } from "@/features/sites/site-form";
import { sitesQueryOptions } from "@/features/sites/sites-hooks";
import { inBackground } from "@/lib/prefetch";

export const Route = createFileRoute("/_app/sites/delete/$domain")({
  loader: ({ context: { queryClient } }) =>
    inBackground(queryClient.prefetchQuery(sitesQueryOptions()), queryClient.prefetchQuery(recipeQueryOptions(SITE_REMOVE_RECIPE))),
  head: () => ({ meta: [{ title: "Delete site | Panel" }] }),
  component: DeleteSiteRoute,
});

function DeleteSiteRoute() {
  const { domain } = Route.useParams();
  return <DeleteSitePage domain={domain} />;
}
