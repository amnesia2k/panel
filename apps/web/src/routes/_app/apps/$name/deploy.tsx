import { createFileRoute } from "@tanstack/react-router";
import { DeployAppPage } from "@/features/apps/components/app-pages";
import { APP_RECIPE } from "@/features/apps/app-form";
import { appsQueryOptions } from "@/features/apps/apps-hooks";
import { recipeQueryOptions } from "@/features/setup/setup-hooks";
import { inBackground } from "@/lib/prefetch";

export const Route = createFileRoute("/_app/apps/$name/deploy")({
  loader: ({ context: { queryClient } }) =>
    inBackground(queryClient.prefetchQuery(appsQueryOptions()), queryClient.prefetchQuery(recipeQueryOptions(APP_RECIPE))),
  head: ({ params }) => ({ meta: [{ title: `Deploy ${params.name} | Panel` }] }),
  component: DeployRoute,
});

function DeployRoute() {
  const { name } = Route.useParams();
  return <DeployAppPage name={name} />;
}
