import { createFileRoute } from "@tanstack/react-router";
import { RecipePage } from "@/features/setup/components/recipe-page";
import { recipeQueryOptions } from "@/features/setup/setup-hooks";

export const Route = createFileRoute("/_app/setup/recipes/$recipeId")({
  loader: ({ context: { queryClient }, params }) => queryClient.prefetchQuery(recipeQueryOptions(params.recipeId)),
  head: () => ({ meta: [{ title: "Server setup | Panel" }] }),
  component: RecipeRoute,
});

function RecipeRoute() {
  const { recipeId } = Route.useParams();
  return <RecipePage recipeId={recipeId} />;
}
