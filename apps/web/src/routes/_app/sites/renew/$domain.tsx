import { createFileRoute } from "@tanstack/react-router";
import { RenewSitePage } from "@/features/sites/components/site-pages";
import { recipeQueryOptions } from "@/features/setup/setup-hooks";
import { SITE_RENEW_RECIPE } from "@/features/sites/site-form";
import { sitesQueryOptions } from "@/features/sites/sites-hooks";

export const Route = createFileRoute("/_app/sites/renew/$domain")({
  loader: ({ context: { queryClient } }) =>
    Promise.all([queryClient.prefetchQuery(sitesQueryOptions()), queryClient.prefetchQuery(recipeQueryOptions(SITE_RENEW_RECIPE))]),
  head: () => ({ meta: [{ title: "Renew certificate | Panel" }] }),
  component: RenewRoute,
});

function RenewRoute() {
  const { domain } = Route.useParams();
  return <RenewSitePage domain={domain} />;
}
