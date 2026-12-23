import { createFileRoute } from "@tanstack/react-router";
import { DeleteAppPage } from "@/features/apps/components/app-pages";
import { APP_REMOVE_RECIPE } from "@/features/apps/app-form";
import { appsQueryOptions } from "@/features/apps/apps-hooks";
import { recipeQueryOptions } from "@/features/setup/setup-hooks";

export const Route = createFileRoute("/_app/apps/$name/delete")({
  loader: ({ context: { queryClient } }) =>
    Promise.all([queryClient.prefetchQuery(appsQueryOptions()), queryClient.prefetchQuery(recipeQueryOptions(APP_REMOVE_RECIPE))]),
  head: ({ params }) => ({ meta: [{ title: `Delete ${params.name} | Panel` }] }),
  component: DeleteRoute,
});

function DeleteRoute() {
  const { name } = Route.useParams();
  return <DeleteAppPage name={name} />;
}
